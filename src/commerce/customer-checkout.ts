import {paypalConfig,createPaypal,inspectPaypal} from "./customer-paypal.js";
import {createHash,randomBytes} from "node:crypto";
import type Database from "better-sqlite3";
import {customerOnlinePayConfig,customerOnlinePayRequest,onlinePayLookupPath,onlinePayCheckoutUrl} from "../dashboard/onlinepay.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";
import {readSales,withSales} from "../sales-store.js";
import {readFinancePayments} from "../manual-finance.js";
import {commercialEnabled} from "./commercial-mandate.js";
import {milestoneBinding} from "./service-milestones.js";
import type {Proposal} from "./service-proposals.js";

type Provider="stripe"|"paypal"|"bank"|"onlinepay";
type Mode="test"|"live";
type State="creating"|"open"|"expired"|"authorised"|"captured"|"settled"|"held"|"refunded"|"disputed"|"reversed"|"unverified";
type Binding={reference:string;business:string;experimentId:number;leadId:string;seller:Proposal["seller"];buyer:string;inputFingerprint:string;
  scope:string;revision:number;amountCents:number;currency:"AUD"|"USD";fulfilment:string;expiresAt:number;acceptedAt:number};
type Checkout={reference:string;binding:Binding;bindingHash:string;provider:Provider;mode:Mode|"manual";
  sellerAccount:string;state:State;hostedUrl:string|null;sessionId:string|null;paymentId:string|null;
  verifiedAt:number|null;createdAt:number;expiresAt:number;balanceId:string|null};
type Row=Omit<Checkout,"binding"> & {binding:string};
export type CustomerSettlement={reference:string;provider:"stripe"|"paypal"|"onlinepay";paymentId:string;sellerAccount:string;
  amountCents:number;currency:"AUD"|"USD";mode:"live";verifiedAt:number;balanceId:string};
export const customerVerificationMaxAge=5*60_000;
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const exists=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS customer_checkouts(
    reference TEXT PRIMARY KEY,binding TEXT NOT NULL,bindingHash TEXT NOT NULL,provider TEXT NOT NULL,
    mode TEXT NOT NULL,sellerAccount TEXT NOT NULL,state TEXT NOT NULL,hostedUrl TEXT,sessionId TEXT UNIQUE,
    paymentId TEXT UNIQUE,verifiedAt INTEGER,createdAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL,balanceId TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS customer_checkout_observations(
      id INTEGER PRIMARY KEY,reference TEXT NOT NULL,at INTEGER NOT NULL,state TEXT NOT NULL,evidence TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_checkout_polls(reference TEXT PRIMARY KEY,attemptedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_checkout_creation_claims(reference TEXT PRIMARY KEY,claimedAt INTEGER NOT NULL);`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_checkout_cancellation_tokens(reference TEXT PRIMARY KEY,tokenHash TEXT NOT NULL,createdAt INTEGER NOT NULL,confirmedAt INTEGER);`);
}
function decode(row:Row):Checkout{return {...row,binding:JSON.parse(row.binding) as Binding};}
function rowFor(db:Database.Database,reference:string){
  return exists(db,"customer_checkouts")?db.prepare<[string],Row>("SELECT * FROM customer_checkouts WHERE reference=?").get(reference):undefined;
}
function saveCancellationToken(reference:string,token:string){
  withSales(db=>db.transaction(()=>{
    schema(db);
    db.prepare("INSERT INTO customer_checkout_cancellation_tokens(reference,tokenHash,createdAt,confirmedAt) VALUES(?,?,?,NULL) ON CONFLICT(reference) DO UPDATE SET tokenHash=excluded.tokenHash")
      .run(reference,hash(token),Date.now());
  }).immediate());
}
export async function cancelCustomerCheckout(reference:string,token:string){
  if(!/^[a-f0-9]{64}$/.test(token))throw Error("Checkout cancellation is unavailable.");
  const valid=readSales(db=>{
    schema(db);
    const stored=db.prepare<[string],{tokenHash:string;confirmedAt:number|null}>("SELECT tokenHash,confirmedAt FROM customer_checkout_cancellation_tokens WHERE reference=?").get(reference);
    const row=rowFor(db,reference);
    return stored && row && row.provider==="stripe" && stored.tokenHash===hash(token)?{confirmedAt:stored.confirmedAt}:null;
  });
  if(!valid)throw Error("Checkout cancellation is unavailable.");
  if(valid.confirmedAt)return {state:"expired" as const,cancelled:true};
  let result=await reconcileCustomerCheckout(reference);
  let cancelled=false;
  if(result.state==="open"){
    const requestedSessionId=result.sessionId;
    let expireAttempted=false;
    const c=config(result.binding);
    try{
      if(c.mode!==result.mode || c.account!==result.sellerAccount)throw Error("Stripe configuration changed.");
      await verifyAccount(c);
      expireAttempted=true;
      const expired=await stripe(c.key,"checkout/sessions/"+encodeURIComponent(result.sessionId!)+"/expire",new URLSearchParams(),
        "mako-customer-cancel-"+hash(reference+"\0"+result.sessionId));
      checkedSession(expired,result,c);
      if(expired.status==="expired" && expired.payment_status==="unpaid" && expired.payment_intent==null){
        saveObservation(reference,"expired",{buyerCancellation:true,sessionId:result.sessionId,requestStartedAt:Date.now()},{sessionId:result.sessionId});
        withSales(db=>db.prepare("UPDATE customer_checkout_cancellation_tokens SET confirmedAt=? WHERE reference=? AND tokenHash=?")
          .run(Date.now(),reference,hash(token)));
        cancelled=true;
        result=customerCheckout(reference)!;
      }else result=await reconcileCustomerCheckout(reference);
    }catch{
      try{
        result=await reconcileCustomerCheckout(reference);
        const current=customerCheckout(reference);
        if(expireAttempted && result.state==="expired" && result.paymentId===null && result.sessionId===requestedSessionId && current?.sessionId===requestedSessionId){
          saveObservation(reference,"expired",{buyerCancellation:true,sessionId:requestedSessionId,requestStartedAt:Date.now()},{sessionId:requestedSessionId});
          withSales(db=>db.prepare("UPDATE customer_checkout_cancellation_tokens SET confirmedAt=? WHERE reference=? AND tokenHash=?")
            .run(Date.now(),reference,hash(token)));
          cancelled=true;
          result=customerCheckout(reference)!;
        }
      }catch{return {state:"unverified" as const,cancelled:false};}
    }
  }
  return {state:result.state,cancelled};
}
export function customerCheckout(reference:string):Checkout|null{
  return readSales(db=>{const row=rowFor(db,reference);return row?decode(row):null;})??null;
}
function bindingFor(db:Database.Database,reference:string):Binding{
  if(!/^SV[0-9A-F]{14}$/.test(reference) || !exists(db,"accepted_proposals"))throw Error("An accepted proposal is required.");
  const stage=milestoneBinding(db,reference);
  if(stage){
    const {p,s,row}=stage;
    return {reference,business:p.brand||p.seller.name,experimentId:p.experimentId,leadId:p.leadId,seller:p.seller,
      buyer:p.recipient,inputFingerprint:hash(s.input),scope:p.scope+" Stage "+(row.ordinal+1)+": "+s.label+" "+s.checksum,
      revision:p.revision,amountCents:s.amountCents,currency:p.currency,fulfilment:p.serviceId,
      expiresAt:p.expiresAt,acceptedAt:stage.row?db.prepare<[string],{acceptedAt:number}>("SELECT acceptedAt FROM accepted_proposals WHERE reference=?").get(row.orderRef)!.acceptedAt:0};
  }
  const row=db.prepare<[string],{terms:string;acceptedAt:number;fingerprint:string;priceCents:number;serviceId:string;experimentId:number;leadId:string}>(
    `SELECT p.terms,p.acceptedAt,o.fingerprint,o.priceCents,o.serviceId,o.experimentId,o.leadId
      FROM accepted_proposals p JOIN service_orders o USING(reference) WHERE reference=?`).get(reference);
  if(!row)throw Error("An accepted proposal is required.");
  const p=JSON.parse(row.terms) as Proposal;
  if(p.milestones)throw Error("Select a milestone for payment.");
  if(p.leadId!==row.leadId || p.experimentId!==row.experimentId || p.serviceId!==row.serviceId ||
    p.priceCents!==row.priceCents || !Number.isSafeInteger(p.priceCents)||p.priceCents<=0 ||
    !["AUD","USD"].includes(p.currency) || !p.seller?.abn || !p.recipient || !p.scope ||
    !Number.isSafeInteger(row.acceptedAt)||row.acceptedAt>p.expiresAt || !/^[a-f0-9]{64}$/.test(row.fingerprint))
    throw Error("Invalid accepted order.");
  if(p.currency==="USD" && (!p.taxEvidence || !Number.isSafeInteger(p.approvedTaxCents) ||
    p.approvedTaxCents!<0 || p.approvedTaxCents!>p.priceCents))throw Error("USD tax approval is required.");
  return {reference,business:p.brand||p.seller.name,experimentId:p.experimentId,leadId:p.leadId,seller:p.seller,buyer:p.recipient,inputFingerprint:row.fingerprint,
    scope:p.scope,revision:p.revision,amountCents:p.priceCents,currency:p.currency as Binding["currency"],
    fulfilment:p.serviceId,expiresAt:p.expiresAt,acceptedAt:row.acceptedAt};
}
// Read-only projection for invoices confirmed before a checkout binding existed.
export function customerAcceptedBinding(reference:string){
  try{return readSales(db=>bindingFor(db,reference))??null;}catch{return null;}
}
function config(binding:Binding){
  const key=process.env.ARCHIPELAGO_CUSTOMER_STRIPE_KEY??"";
  const account=process.env.ARCHIPELAGO_CUSTOMER_STRIPE_ACCOUNT??"";
  const abn=process.env.ARCHIPELAGO_CUSTOMER_STRIPE_ABN??"";
  const mode:Mode|null=/^[rs]k_test_[a-zA-Z0-9]+$/.test(key)?"test":
    /^[rs]k_live_[a-zA-Z0-9]+$/.test(key)&&process.env.ARCHIPELAGO_CUSTOMER_STRIPE_LIVE==="1"?"live":null;
  if(!mode || !/^acct_[a-zA-Z0-9]+$/.test(account)||abn!==binding.seller.abn)throw Error("Customer Stripe is unavailable for this seller.");
  return {key,account,mode};
}
export function customerCheckoutAvailability(reference:string,provider:"stripe"|"paypal"="stripe"){
  try{
    const binding=readSales(db=>bindingFor(db,reference));
    const {mode}=provider==="paypal"?paypalConfig(binding!):config(binding!);
    return {state:"configured" as const,mode};
  }catch{return {state:"unavailable" as const,mode:null};}
}
async function stripe(key:string,path:string,data?:URLSearchParams,id?:string){
  const r=await fetch("https://api.stripe.com/v1/"+path,{method:data?"POST":"GET",redirect:"error",
    signal:AbortSignal.timeout(12000),headers:{Authorization:"Bearer "+key,...(id?{"Idempotency-Key":id}:{})},body:data});
  if(!r.ok)throw Error("Stripe verification or request failed.");
  return await r.json() as Record<string,any>;
}
async function verifyAccount(c:ReturnType<typeof config>){
  const account=await stripe(c.key,"account");
  if(account.object!=="account" || account.id!==c.account || account.charges_enabled!==true)
    throw Error("Stripe account does not match the approved seller.");
}
function publicOrigin(){
  const u=new URL(process.env.ARCHIPELAGO_DELIVERY_ORIGIN??"");
  if(u.protocol!=="https:" || u.href!==u.origin+"/")throw Error("Configure the buyer HTTPS origin.");
  return u.origin;
}
function saveObservation(reference:string,state:State,evidence:Record<string,unknown>,fields:Partial<Row>={}){
  withSales(db=>db.transaction(()=>{
    schema(db);
    const row=rowFor(db,reference);
    if(!row)throw Error("Unknown checkout.");
    if(row.state==="expired" && (state==="open" || state==="unverified")){
      db.prepare("INSERT INTO customer_checkout_observations(reference,at,state,evidence) VALUES(?,?,?,?)")
        .run(reference,Date.now(),state,JSON.stringify({...evidence,superseded:true,reason:"A confirmed expiry is terminal."}));
      return;
    }
    // Concurrent polls may finish in the opposite order. Retain their evidence
    // without allowing an older request to replace a newer verification.
    const started=evidence.requestStartedAt;
    const latest=db.prepare<[string],{started:number}>("SELECT MAX(json_extract(evidence,'$.requestStartedAt')) AS started FROM customer_checkout_observations WHERE reference=? AND COALESCE(json_extract(evidence,'$.superseded'),0)=0").get(reference);
    if(typeof started==="number" && latest && (latest.started??0)>started){
      db.prepare("INSERT INTO customer_checkout_observations(reference,at,state,evidence) VALUES(?,?,?,?)")
        .run(reference,Date.now(),state,JSON.stringify({...evidence,superseded:true}));
      return;
    }
    // Once an actual payment identity is observed it must never be replaced.
    if((fields.paymentId && row.paymentId && fields.paymentId!==row.paymentId) ||
      (fields.sessionId && row.sessionId && fields.sessionId!==row.sessionId))throw Error("Conflicting Stripe identity.");
    const next={...row,...fields,state,verifiedAt:Date.now()};
    db.prepare(`UPDATE customer_checkouts SET state=@state,hostedUrl=@hostedUrl,sessionId=@sessionId,
      paymentId=@paymentId,verifiedAt=@verifiedAt,balanceId=@balanceId WHERE reference=@reference`).run(next);
    db.prepare("INSERT INTO customer_checkout_observations(reference,at,state,evidence) VALUES(?,?,?,?)")
      .run(reference,Date.now(),state,JSON.stringify(evidence));
  }).immediate());
}
function bind(reference:string,provider:Provider,approved:boolean){
  if(!approved || !commercialEnabled())throw Error("Approve the customer payment method first.");
  if(provider==="stripe" || provider==="paypal"){
    const paid=readFinancePayments(f=>f.orderPayments("chief-of-staff").some(p=>p.reference===reference) || f.orderReversals("chief-of-staff").has(reference));
    if(paid)throw Error("This order already has a confirmed payment.");
  }
  return withSales(db=>db.transaction(()=>{
    schema(db);
    const binding=bindingFor(db,reference), existing=rowFor(db,reference);
    if(existing){
      if(existing.provider!==provider || existing.bindingHash!==hash(JSON.stringify(binding)))throw Error("This order already has a different payment binding.");
      return decode(existing);
    }
    if(Date.now()>=binding.expiresAt)throw Error("The accepted terms have expired.");
    if(provider==="bank" && binding.currency!=="AUD")throw Error("No approved bank transfer route for this currency.");
    const c=provider==="stripe"?config(binding):provider==="paypal"?paypalConfig(binding):null;
    const op=provider==="onlinepay"?customerOnlinePayConfig(binding.seller.abn):null;
    if(op && binding.currency!=="AUD")throw Error("OnlinePay requires AUD.");
    const now=Date.now(), expiresAt=Math.min(binding.expiresAt,now+23*3600000);
    if(c && expiresAt<now+30*60000)throw Error("Too little time remains for hosted checkout.");
    if(c)publicOrigin();
    const json=JSON.stringify(binding);
    db.prepare(`INSERT INTO customer_checkouts(reference,binding,bindingHash,provider,mode,sellerAccount,state,createdAt,expiresAt)
      VALUES(?,?,?,?,?,?,?, ?,?)`).run(reference,json,hash(json),provider,c?.mode??op?.mode??"manual",c?.account??op?.entityId??binding.seller.abn,
        provider==="bank"?"open":"creating",now,expiresAt);
    return decode(rowFor(db,reference)!);
  }).immediate());
}
// Existing bank confirmation calls this before recording a receipt.
export function bindCustomerBank(reference:string){
  const hasProposal=readSales(db=>exists(db,"accepted_proposals") &&
    !!db.prepare("SELECT 1 FROM accepted_proposals WHERE reference=?").get(reference) || !!milestoneBinding(db,reference));
  // Legacy invoices retain their existing AUD bank workflow.
  if(hasProposal)bind(reference,"bank",true);
}
function checkedSession(s:Record<string,any>,row:Checkout,c:ReturnType<typeof config>){
  const b=row.binding;
  if(s.object!=="checkout.session" || !/^cs_(test|live)_[a-zA-Z0-9]+$/.test(s.id) ||
    s.livemode!==(c.mode==="live") || s.mode!=="payment" || s.client_reference_id!==b.reference ||
    s.metadata?.binding!==row.bindingHash || s.metadata?.reference!==b.reference ||
    s.amount_total!==b.amountCents || s.currency!==b.currency.toLowerCase() ||
    s.customer_email?.toLowerCase()!==b.buyer.toLowerCase() || (row.sessionId && row.sessionId!==s.id))
    throw Error("Stripe session does not match the accepted order.");
}
export async function startCustomerCheckout(input:{reference:string;provider:Provider;approved:boolean}){
  if(!["stripe","paypal","bank","onlinepay"].includes(input.provider))throw Error("Choose a payment method.");
  const prior=customerCheckout(input.reference);
  const row=bind(input.reference,input.provider,input.approved===true);
  if(row.provider==="onlinepay"){
    if(prior)return reconcileCustomerCheckout(row.reference);
    const claimed=withSales(db=>db.transaction(()=>{
      schema(db);
      return db.prepare("INSERT OR IGNORE INTO customer_checkout_creation_claims VALUES(?,?)").run(row.reference,Date.now()).changes===1;
    }).immediate());
    if(!claimed)return reconcileCustomerCheckout(row.reference);
    const c=customerOnlinePayConfig(row.binding.seller.abn);
    if(c.mode!==row.mode || c.entityId!==row.sellerAccount)throw Error("OnlinePay merchant changed.");
    const name=row.binding.business+" · "+row.binding.fulfilment;
    const checkout=opRecord(await customerOnlinePayRequest(row.binding.seller.abn,c.entityId,c.mode,"/checkout-service/v2/checkout",{
      entity_id:c.entityId,currency_code:"AUD",amount:row.binding.amountCents,merchant_reference:row.reference,
      interaction_type:"PAYMENT_LINK",receipt_type:"FULL_RECEIPT",allow_customer_inputs:true,
      sales_description:name,line_items:[{name,quantity:1,unit_price:row.binding.amountCents,total_amount:row.binding.amountCents}],
      expiry_time:new Date(Math.min(row.expiresAt,Date.now()+86400000)).toISOString(),
      configurations:{card:{mode:"3DS_PAYMENT",payment_contract_id:c.contractId,capture_now:true,shopper_interaction:"ECOMMERCE",
        threed_secure:{enabled:true,threeds_contract_id:c.threeDsId}}}
    }));
    checkOpCheckout(checkout,row);
    const id=opId(checkout.id),url=onlinePayCheckoutUrl(checkout.url,id);
    saveObservation(row.reference,"open",{checkoutId:id},{sessionId:id,hostedUrl:url});
    return customerCheckout(row.reference)!;
  }
  if(row.provider==="bank")return row;
  if(row.provider==="paypal"){
    if(row.sessionId)return reconcileCustomerCheckout(row.reference);
    if(Date.now()-row.createdAt>= 5*3600000 || Date.now()>=row.expiresAt)throw Error("Creation needs manual reconciliation.");
    const result=await createPaypal(row,publicOrigin());
    saveObservation(row.reference,"open",{sessionId:result.sessionId},{sessionId:result.sessionId,hostedUrl:result.hostedUrl});
    return customerCheckout(row.reference)!;
  }
  const c=config(row.binding);
  if(c.mode!==row.mode || c.account!==row.sellerAccount)throw Error("Stripe configuration changed.");
  await verifyAccount(c);
  if(row.sessionId)return reconcileCustomerCheckout(row.reference);
  // Stripe may prune idempotency keys after 24 hours. An older uncertain
  // creation needs manual provider investigation before any new request.
  if(Date.now()-row.createdAt>=23*3600000 || Date.now()>=row.expiresAt)throw Error("Creation needs manual reconciliation.");
  const origin=publicOrigin(), b=row.binding;
  const cancelToken=randomBytes(32).toString("hex");
  const data=new URLSearchParams({
    mode:"payment",success_url:origin+"/payment-return",cancel_url:origin+"/payment-return?reference="+encodeURIComponent(row.reference)+"&cancel_token="+cancelToken,
    client_reference_id:b.reference,customer_email:b.buyer,expires_at:String(Math.floor(row.expiresAt/1000)),
    "payment_method_types[0]":"card","line_items[0][quantity]":"1",
    "line_items[0][price_data][currency]":b.currency.toLowerCase(),
    "line_items[0][price_data][unit_amount]":String(b.amountCents),
    "line_items[0][price_data][product_data][name]":b.business+" · "+b.fulfilment,
    "metadata[reference]":b.reference,"metadata[binding]":row.bindingHash,
    "payment_intent_data[metadata][reference]":b.reference,"payment_intent_data[metadata][binding]":row.bindingHash
  });
  const session=await stripe(c.key,"checkout/sessions",data,"mako-customer-"+row.bindingHash);
  checkedSession(session,row,c);
  let returnedCancel:URL;
  try{returnedCancel=new URL(session.cancel_url);}catch{throw Error("Invalid checkout cancellation URL.");}
  const returnedToken=returnedCancel.searchParams.get("cancel_token");
  if(returnedCancel.origin!==origin || returnedCancel.pathname!=="/payment-return" || returnedCancel.searchParams.get("reference")!==row.reference || !returnedToken || !/^[a-f0-9]{64}$/.test(returnedToken))
    throw Error("Checkout cancellation identity mismatch.");
  saveCancellationToken(row.reference,returnedToken);
  if(typeof session.url!=="string" || new URL(session.url).origin!=="https://checkout.stripe.com")throw Error("Invalid hosted checkout URL.");
  saveObservation(row.reference,"open",{sessionId:session.id},{sessionId:session.id,hostedUrl:session.url});
  return customerCheckout(row.reference)!;
}
export async function reconcileCustomerCheckout(reference:string){
  const row=customerCheckout(reference);
  if(row?.provider==="onlinepay")return reconcileOnlinePay(row);
  if(!row || row.provider==="bank" || !row.sessionId)throw Error("No hosted session to reconcile.");
  if(row.provider==="paypal"){
    const requestStartedAt=Date.now();
    try{
      const result=await inspectPaypal(row);
      const {state,paymentId,balanceId,payment}=result;
      saveObservation(reference,state,{requestStartedAt,sessionId:row.sessionId,paymentId:paymentId??null,balanceId:balanceId??null,payment:payment??null},
        {...(paymentId?{paymentId}:{}),...(balanceId?{balanceId}:{})});
      return customerCheckout(reference)!;
    }catch(error){
      saveObservation(reference,"unverified",{requestStartedAt,reason:"Provider verification failed."});throw error;
    }
  }
  const requestStartedAt=Date.now();
  try{
    const c=config(row.binding);
    if(c.mode!==row.mode || c.account!==row.sellerAccount)throw Error("Stripe configuration changed.");
    await verifyAccount(c);
    const session=await stripe(c.key,"checkout/sessions/"+encodeURIComponent(row.sessionId));
    checkedSession(session,row,c);
    let state:State=session.status==="expired" && session.payment_status==="unpaid" && session.payment_intent==null
      ?"expired":session.status==="open" && session.payment_status==="unpaid" && session.payment_intent==null?"open":"held";
    let paymentId:string|undefined, balanceId:string|undefined;
    let payment:Record<string,unknown>|undefined;
    if(session.payment_intent){
      if(typeof session.payment_intent!=="string" || !/^pi_[a-zA-Z0-9]+$/.test(session.payment_intent))throw Error("Invalid payment identity.");
      const pi=await stripe(c.key,"payment_intents/"+session.payment_intent);
      if(pi.object!=="payment_intent" || pi.id!==session.payment_intent || pi.livemode!==(c.mode==="live") ||
        pi.amount!==row.binding.amountCents || pi.currency!==row.binding.currency.toLowerCase() ||
        pi.metadata?.binding!==row.bindingHash || pi.metadata?.reference!==reference)throw Error("Payment intent mismatch.");
      paymentId=pi.id;
      if(pi.status==="requires_capture")state="authorised";
      else if(pi.status==="succeeded"){
        if(pi.amount_received!==row.binding.amountCents || !/^ch_[a-zA-Z0-9]+$/.test(pi.latest_charge??""))throw Error("Capture mismatch.");
        const charge=await stripe(c.key,"charges/"+pi.latest_charge);
        if(charge.object!=="charge" || charge.id!==pi.latest_charge || charge.payment_intent!==pi.id ||
          charge.livemode!==(c.mode==="live") || charge.amount!==row.binding.amountCents ||
          charge.currency!==row.binding.currency.toLowerCase())throw Error("Charge mismatch.");
        if(!Number.isSafeInteger(charge.amount_refunded) || charge.amount_refunded<0 ||
          charge.amount_refunded>row.binding.amountCents || typeof charge.disputed!=="boolean" ||
          typeof charge.refunded!=="boolean" || (charge.refunded && charge.amount_refunded!==row.binding.amountCents))
          throw Error("Invalid charge adjustments.");
        let disputeState:"disputed"|"reversed"|null=null;
        if(charge.disputed){
          disputeState="disputed";
          if(charge.dispute){
            if(!/^dp_[a-zA-Z0-9]+$/.test(charge.dispute))throw Error("Invalid dispute identity.");
            const dispute=await stripe(c.key,"disputes/"+charge.dispute);
            if(dispute.object!=="dispute" || dispute.id!==charge.dispute || dispute.charge!==charge.id ||
              dispute.amount!==row.binding.amountCents || dispute.currency!==row.binding.currency.toLowerCase())
              throw Error("Dispute mismatch.");
            if(dispute.status==="lost")disputeState="reversed";
            else if(dispute.status==="won")disputeState=null;
          }
        }
        if(charge.captured!==true || charge.paid!==true || charge.status!=="succeeded" ||
          charge.amount_captured!==row.binding.amountCents)state="held";
        else{
          state="captured";
          payment={chargeId:charge.id,paidAt:Number.isSafeInteger(charge.created)&&charge.created>0?charge.created*1000:null,
            refundedCents:charge.amount_refunded,feeCents:null,settlementAvailable:false};
          if(charge.balance_transaction){
            if(!/^txn_[a-zA-Z0-9]+$/.test(charge.balance_transaction))throw Error("Invalid balance identity.");
            const balance=await stripe(c.key,"balance_transactions/"+charge.balance_transaction);
            if(balance.object!=="balance_transaction" || balance.id!==charge.balance_transaction ||
              balance.source!==charge.id || balance.amount!==row.binding.amountCents ||
              balance.currency!==row.binding.currency.toLowerCase())throw Error("Settlement currency or amount mismatch.");
            balanceId=balance.id;
            if(Number.isSafeInteger(balance.fee) && balance.fee>=0)payment.feeCents=balance.fee;
            payment.settlementAvailable=balance.status==="available" && session.payment_status==="paid" && session.status==="complete";
            if(balance.status==="available" && session.payment_status==="paid" && session.status==="complete")state="settled";
            else state="held";
          }
          if(disputeState)state=disputeState;
          else if((charge.amount_refunded>0 || charge.refunded) && payment.settlementAvailable)state="refunded";
        }
      }
    }
    saveObservation(reference,state,{requestStartedAt,sessionId:row.sessionId,paymentId:paymentId??null,balanceId:balanceId??null,payment:payment??null},
      {...(paymentId?{paymentId}:{}),...(balanceId?{balanceId}:{})});
    return customerCheckout(reference)!;
  }catch(error){
    saveObservation(reference,"unverified",{requestStartedAt,reason:"Provider verification failed."});
    throw error;
  }
}
export function activeCustomerSettlement(reference:string,now=Date.now()):CustomerSettlement|null{
  const row=customerCheckout(reference);
  if(row?.provider==="onlinepay"){
    if(row.mode!=="live" || row.state!=="captured" || !row.paymentId || !row.verifiedAt ||
      row.verifiedAt>now || now-row.verifiedAt>customerVerificationMaxAge)return null;
    try{
      const c=customerOnlinePayConfig(row.binding.seller.abn);
      const p=readCustomerPaymentLedger(now,reference).payments.find(p=>p.provider==="onlinepay" && p.paymentId===row.paymentId);
      if(c.mode!=="live" || c.entityId!==row.sellerAccount || !p || p.state!=="settled" || !p.bankStatementId)return null;
      return {reference,provider:"onlinepay",paymentId:row.paymentId,sellerAccount:row.sellerAccount,
        amountCents:row.binding.amountCents,currency:row.binding.currency,mode:"live",verifiedAt:row.verifiedAt,balanceId:p.bankStatementId};
    }catch{return null;}
  }
  if(!row || row.provider==="bank" || row.mode!=="live" || row.state!=="settled" ||
    !row.paymentId || !row.balanceId || row.verifiedAt===null || row.verifiedAt>now ||
    now-row.verifiedAt>customerVerificationMaxAge)return null;
  try{
    const binding=readSales(db=>bindingFor(db,reference));
    const c=row.provider==="paypal"?paypalConfig(binding!):config(binding!);
    if(c.mode!=="live" || c.account!==row.sellerAccount || hash(JSON.stringify(binding))!==row.bindingHash)return null;
  }catch{return null;}
  return {reference,provider:row.provider,paymentId:row.paymentId,sellerAccount:row.sellerAccount,
    amountCents:row.binding.amountCents,currency:row.binding.currency,mode:"live",verifiedAt:row.verifiedAt,balanceId:row.balanceId};
}

// Poll only sessions whose evidence is due. Recheck settled sessions too,
// because refunds and disputes can arrive after the original capture.
export function dueCustomerCheckouts(now=Date.now(),limit=20):string[]{
  if(!Number.isSafeInteger(now)||!Number.isSafeInteger(limit)||limit<1)return [];
  return readSales(db=>due(db,now,limit))??[];
}
function due(db:Database.Database,now:number,limit:number){
  if(!exists(db,"customer_checkouts"))return [];
  const polls=exists(db,"customer_checkout_polls");
  const join=polls?"LEFT JOIN customer_checkout_polls p ON p.reference=c.reference":"";
  const attempted=polls?"p.attemptedAt":"NULL";
  return db.prepare<[number,number],{reference:string}>(`SELECT c.reference FROM customer_checkouts c ${join}
    WHERE ((c.provider IN ('stripe','paypal') AND c.sessionId IS NOT NULL) OR (c.provider='onlinepay' AND c.state NOT IN ('failed')))
      AND MAX(COALESCE(c.verifiedAt,0),COALESCE(${attempted},0))<=?
    ORDER BY MAX(COALESCE(c.verifiedAt,0),COALESCE(${attempted},0)),c.createdAt,c.reference LIMIT ?`)
    .all(now-60_000,Math.min(limit,20)).map(r=>r.reference);
}
export async function refreshDueCustomerCheckouts(limit=20){
  if(!Number.isSafeInteger(limit)||limit<1)return {refreshed:0,failed:0};
  const now=Date.now();
  // Claim before contacting the provider. A crash or malformed record must
  // never keep the same reference at the front of the queue.
  const references=withSales(db=>db.transaction(()=>{
    if(!exists(db,"customer_checkouts"))return [];
    schema(db);
    const refs=due(db,now,limit);
    const claim=db.prepare("INSERT INTO customer_checkout_polls VALUES(?,?) ON CONFLICT(reference) DO UPDATE SET attemptedAt=excluded.attemptedAt");
    for(const ref of refs)claim.run(ref,now);
    return refs;
  }).immediate());
  let refreshed=0,failed=0;
  for(const reference of references){
    try{await reconcileCustomerCheckout(reference);refreshed++;}catch{failed++;}
  }
  return {refreshed,failed};
}

function opRecord(v:unknown):Record<string,any>{
  if(!v || typeof v!=="object" || Array.isArray(v))throw Error("Invalid OnlinePay response.");
  return v as Record<string,any>;
}
function opId(v:unknown){
  if(typeof v!=="string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v))throw Error("Invalid OnlinePay identity.");
  return v.toLowerCase();
}
function checkOpCheckout(c:Record<string,any>,row:Checkout){
  if(c.entity_id!==row.sellerAccount || c.merchant_reference!==row.reference || c.currency_code!=="AUD" ||
    c.amount!==row.binding.amountCents || c.interaction_type!=="PAYMENT_LINK" ||
    (row.sessionId && opId(c.id)!==row.sessionId))throw Error("OnlinePay checkout does not match the accepted order.");
  opId(c.id);
}
async function reconcileOnlinePay(row:Checkout){
  const requestStartedAt=Date.now();
  try{
    if(row.mode!=="test" && row.mode!=="live")throw Error("Invalid OnlinePay mode.");
    const mode=row.mode,abn=row.binding.seller.abn,entity=row.sellerAccount;
    const request=(endpoint:string)=>customerOnlinePayRequest(abn,entity,mode,endpoint);
    let c:Record<string,any>;
    if(row.sessionId)c=opRecord(await request("/checkout-service/v2/checkout/"+opId(row.sessionId)));
    else{
      const found=await request(onlinePayLookupPath(entity,row.reference));
      if(!Array.isArray(found) || found.length!==1)throw Error("Checkout creation is unconfirmed. Check OnlinePay before retrying.");
      c=opRecord(found[0]);
    }
    checkOpCheckout(c,row);
    const sessionId=opId(c.id),hostedUrl=onlinePayCheckoutUrl(c.url,sessionId);
    if(!c.transaction_id){
      if(row.paymentId)throw Error("Previously observed transaction is missing.");
      saveObservation(row.reference,"open",{requestStartedAt},{sessionId,hostedUrl});
      return customerCheckout(row.reference)!;
    }
    const paymentId=opId(c.transaction_id);
    if(row.paymentId && row.paymentId!==paymentId)throw Error("Conflicting OnlinePay transaction.");
    const t=opRecord(await request("/api/v2/transaction/"+paymentId));
    if(t.id!==paymentId || t.entity_id!==entity || t.merchant_reference!==row.reference || t.currency_code!=="AUD")
      throw Error("OnlinePay transaction does not match the order.");
    const money=(v:unknown)=>typeof v==="string" && /^\d+(\.\d{1,2})?$/.test(v)?Math.round(Number(v)*100):-1;
    const exact=money(t.amount)===row.binding.amountCents && money(t.payment_summary?.captured_amount)===row.binding.amountCents;
    const successful=["APPROVED","AUTHORISED","COMPLETED","SETTLED","RECONCILED"].includes(String(t.transaction_status));
    let state:State="held";
    if(t.transaction_type==="SALE" && exact && successful){
      const end=Date.now(),window=29*86400000,start=(row.createdAt||end)-60000;
      if(end-start>6*window)throw Error("Older OnlinePay history requires review.");
      let changed=false;
      for(let since=start;since<end;since+=window){
        const q=new URLSearchParams({merchant_reference:row.reference,_limit:"100",created_start:new Date(since).toISOString(),
          created_end:new Date(Math.min(end,since+window)).toISOString()});
        const related=await request("/api/v2/transactions?"+q);
        if(!Array.isArray(related) || related.length>=100)throw Error("OnlinePay history is incomplete.");
        changed ||= related.some(v=>{
          const x=opRecord(v);
          return x.id!==paymentId && (x.parent_id===paymentId || x.merchant_reference===row.reference) &&
            ["REFUND","VOID","CANCEL","SALE","CHARGEBACK"].includes(String(x.transaction_type)) &&
            !["DECLINED","FAILED","REJECTED","CANCELLED"].includes(String(x.transaction_status));
        });
      }
      state=changed?"disputed":"captured";
    }else if(["REFUNDED","PARTIALLY_REFUNDED"].includes(String(t.transaction_status)))state="refunded";
    else if(["REVERSED","DISPUTED"].includes(String(t.transaction_status)))state="disputed";
    // Provider capture has no bank authority. The separate exact bank match
    // controls settlement and release.
    saveObservation(row.reference,state,{requestStartedAt,paymentId,payment:{chargeId:paymentId,
      paidAt:typeof t.created_at==="string" && Number.isFinite(Date.parse(t.created_at))?Date.parse(t.created_at):null,
      refundedCents:state==="refunded"?row.binding.amountCents:0,feeCents:null,settlementAvailable:state==="captured"}},
      {sessionId,hostedUrl,paymentId});
    return customerCheckout(row.reference)!;
  }catch(error){
    saveObservation(row.reference,"unverified",{requestStartedAt,reason:"OnlinePay verification failed."});
    throw error;
  }
}
