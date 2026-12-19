import {paypalConfig,createPaypal,inspectPaypal} from "./customer-paypal.js";
import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {readSales,withSales} from "../sales-store.js";
import {readFinancePayments} from "../manual-finance.js";
import {commercialEnabled} from "./commercial-mandate.js";
import type {Proposal} from "./service-proposals.js";

type Provider="stripe"|"paypal"|"bank";
type Mode="test"|"live";
type State="creating"|"open"|"authorised"|"captured"|"settled"|"held"|"refunded"|"disputed"|"reversed"|"unverified";
type Binding={reference:string;business:string;experimentId:number;leadId:string;seller:Proposal["seller"];buyer:string;inputFingerprint:string;
  scope:string;revision:number;amountCents:number;currency:"AUD"|"USD";fulfilment:string;expiresAt:number;acceptedAt:number};
type Checkout={reference:string;binding:Binding;bindingHash:string;provider:Provider;mode:Mode|"manual";
  sellerAccount:string;state:State;hostedUrl:string|null;sessionId:string|null;paymentId:string|null;
  verifiedAt:number|null;createdAt:number;expiresAt:number;balanceId:string|null};
type Row=Omit<Checkout,"binding"> & {binding:string};
export type CustomerSettlement={reference:string;provider:"stripe"|"paypal";paymentId:string;sellerAccount:string;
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
    CREATE TABLE IF NOT EXISTS customer_checkout_polls(reference TEXT PRIMARY KEY,attemptedAt INTEGER NOT NULL);`);
}
function decode(row:Row):Checkout{return {...row,binding:JSON.parse(row.binding) as Binding};}
function rowFor(db:Database.Database,reference:string){
  return exists(db,"customer_checkouts")?db.prepare<[string],Row>("SELECT * FROM customer_checkouts WHERE reference=?").get(reference):undefined;
}
export function customerCheckout(reference:string):Checkout|null{
  return readSales(db=>{const row=rowFor(db,reference);return row?decode(row):null;})??null;
}
function bindingFor(db:Database.Database,reference:string):Binding{
  if(!/^SV[0-9A-F]{14}$/.test(reference) || !exists(db,"accepted_proposals"))throw Error("An accepted proposal is required.");
  const row=db.prepare<[string],{terms:string;acceptedAt:number;fingerprint:string;priceCents:number;serviceId:string;experimentId:number;leadId:string}>(
    `SELECT p.terms,p.acceptedAt,o.fingerprint,o.priceCents,o.serviceId,o.experimentId,o.leadId
      FROM accepted_proposals p JOIN service_orders o USING(reference) WHERE reference=?`).get(reference);
  if(!row)throw Error("An accepted proposal is required.");
  const p=JSON.parse(row.terms) as Proposal;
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
    const now=Date.now(), expiresAt=Math.min(binding.expiresAt,now+23*3600000);
    if(c && expiresAt<now+30*60000)throw Error("Too little time remains for hosted checkout.");
    if(c)publicOrigin();
    const json=JSON.stringify(binding);
    db.prepare(`INSERT INTO customer_checkouts(reference,binding,bindingHash,provider,mode,sellerAccount,state,createdAt,expiresAt)
      VALUES(?,?,?,?,?,?,?, ?,?)`).run(reference,json,hash(json),provider,c?.mode??"manual",c?.account??binding.seller.abn,
        provider==="bank"?"open":"creating",now,expiresAt);
    return decode(rowFor(db,reference)!);
  }).immediate());
}
// Existing bank confirmation calls this before recording a receipt.
export function bindCustomerBank(reference:string){
  const hasProposal=readSales(db=>exists(db,"accepted_proposals") &&
    !!db.prepare("SELECT 1 FROM accepted_proposals WHERE reference=?").get(reference));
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
  if(input.provider!=="stripe" && input.provider!=="paypal" && input.provider!=="bank")throw Error("Choose a payment method.");
  const row=bind(input.reference,input.provider,input.approved===true);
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
  const data=new URLSearchParams({
    mode:"payment",success_url:origin+"/payment-return",cancel_url:origin+"/payment-return",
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
  if(typeof session.url!=="string" || new URL(session.url).origin!=="https://checkout.stripe.com")throw Error("Invalid hosted checkout URL.");
  saveObservation(row.reference,"open",{sessionId:session.id},{sessionId:session.id,hostedUrl:session.url});
  return customerCheckout(row.reference)!;
}
export async function reconcileCustomerCheckout(reference:string){
  const row=customerCheckout(reference);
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
    let state:State="open";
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
    WHERE c.provider IN ('stripe','paypal') AND c.sessionId IS NOT NULL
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
