import {createHash,randomBytes,randomUUID,timingSafeEqual} from "node:crypto";
import type Database from "better-sqlite3";
import {readSales,withSales,salesEmail} from "../sales-store.js";
import {readFinanceProjection} from "../manual-finance.js";
import {commercialEnabled} from "./commercial-mandate.js";
import {fleetPaused} from "../state/fleet-state.js";
import {approvedServiceIds} from "./service-mandate.js";
import {allServices,fulfilService,validateServiceInput,verifyService} from "./service-catalog.js";
import {hostEffectDigest,runRuntimeHostEffect} from "../continuity/host-coordinator.js";

type Terms={serviceRevision:string;independenceEvidence:string|null;businessId:string;business:string;seller:string;abn:string;buyer:string;serviceId:string;
  scope:string;amountCents:number;currency:"AUD";interval:"month";input:string};
type Row={id:string;tokenHash:string;terms:string;binding:string;createdAt:number;authorisedAt:number|null;
  mode:"test"|"live"|null;account:string|null;sessionId:string|null;url:string|null;subscriptionId:string|null;
  cancelAt:number|null;cancelledAt:number|null;verifiedAt:number|null;uncertain:number;revision:number};
type Period={invoiceId:string;subscriptionId:string;chargeId:string|null;paymentId:string|null;start:number;end:number;
  amountCents:number;refundedCents:number;state:"failed"|"held"|"settled"|"refunded"|"disputed";paidAt:number|null};
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const exists=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS customer_subscriptions(
    id TEXT PRIMARY KEY,tokenHash TEXT UNIQUE NOT NULL,terms TEXT NOT NULL,binding TEXT NOT NULL,
    createdAt INTEGER NOT NULL,authorisedAt INTEGER,mode TEXT,account TEXT,sessionId TEXT UNIQUE,url TEXT,
    subscriptionId TEXT UNIQUE,cancelAt INTEGER,cancelledAt INTEGER,verifiedAt INTEGER,uncertain INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS subscription_periods(
      invoiceId TEXT PRIMARY KEY,subscriptionId TEXT NOT NULL,chargeId TEXT UNIQUE,paymentId TEXT UNIQUE,start INTEGER NOT NULL,
      end INTEGER NOT NULL,amountCents INTEGER NOT NULL,refundedCents INTEGER NOT NULL,state TEXT NOT NULL,paidAt INTEGER,
      offerId TEXT NOT NULL REFERENCES customer_subscriptions(id),UNIQUE(offerId,start));
    CREATE TABLE IF NOT EXISTS subscription_observations(
      id INTEGER PRIMARY KEY,offerId TEXT NOT NULL,invoiceId TEXT NOT NULL,at INTEGER NOT NULL,evidence TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS subscription_releases(
      invoiceId TEXT PRIMARY KEY,offerId TEXT NOT NULL,at INTEGER NOT NULL,checksum TEXT NOT NULL); `);
}
function byToken(token:string){
  if(typeof token!=="string" || !/^[a-f0-9]{64}$/.test(token))throw Error("Unavailable.");
  const row=readSales(db=>exists(db,"customer_subscriptions")?
    db.prepare<[string],Row>("SELECT * FROM customer_subscriptions WHERE tokenHash=?").get(hash(token)):undefined);
  if(!row || !timingSafeEqual(Buffer.from(row.tokenHash),Buffer.from(hash(token))))throw Error("Unavailable.");
  return row;
}
function byId(id:string){
  const row=readSales(db=>db.prepare<[string],Row>("SELECT * FROM customer_subscriptions WHERE id=?").get(id));
  if(!row)throw Error("Unavailable.");
  return row;
}
function terms(row:Row):Terms{
  if(hash(row.terms)!==row.binding)throw Error("Invalid terms.");
  return JSON.parse(row.terms) as Terms;
}
function config(t:Terms){
  const key=process.env.ARCHIPELAGO_CUSTOMER_STRIPE_KEY??"";
  const account=process.env.ARCHIPELAGO_CUSTOMER_STRIPE_ACCOUNT??"";
  const mode=/^[rs]k_test_[a-zA-Z0-9]+$/.test(key)?"test":
    /^[rs]k_live_[a-zA-Z0-9]+$/.test(key)&&process.env.ARCHIPELAGO_CUSTOMER_STRIPE_LIVE==="1"?"live":null;
  if(!mode || !/^acct_[a-zA-Z0-9]+$/.test(account) || process.env.ARCHIPELAGO_CUSTOMER_STRIPE_ABN!==t.abn)
    throw Error("Recurring provider unavailable for this seller.");
  return {key,account,mode};
}
function origin(){
  const u=new URL(process.env.ARCHIPELAGO_DELIVERY_ORIGIN??"");
  if(u.protocol!=="https:" || u.href!==u.origin+"/")throw Error("Configure the buyer HTTPS origin.");
  return u.origin;
}
async function stripe(key:string,path:string,data?:URLSearchParams,id?:string):Promise<Record<string,any>>{
  const perform=async()=>{
    const r=await fetch("https://api.stripe.com/v1/"+path,{method:data?"POST":"GET",redirect:"error",
      signal:AbortSignal.timeout(12000),headers:{Authorization:"Bearer "+key,"Stripe-Version":"2024-06-20",
        ...(id?{"Idempotency-Key":id}:{})},body:data});
    if(!r.ok)throw Error("Provider verification failed.");
    return await r.json() as Record<string,any>;
  };
  if(!data)return perform();
  if(!id)throw Error("Subscription writes require a stable provider request identity.");
  const digest=hostEffectDigest({path,id,data:data.toString()});
  return runRuntimeHostEffect(`stripe-subscription:${hostEffectDigest(id)}`,digest,perform);
}
async function verifyAccount(row:Row){
  if(fleetPaused())throw Error("Provider access is paused.");
  const c=config(terms(row));
  if(row.account && (row.account!==c.account || row.mode!==c.mode))throw Error("Provider changed.");
  const a=await stripe(c.key,"account");
  if(a.object!=="account" || a.id!==c.account || a.charges_enabled!==true)throw Error("Seller account mismatch.");
  return c;
}
function update(id:string,fields:Partial<Row>){
  withSales(db=>{
    const keys=Object.keys(fields) as (keyof Row)[];
    if(keys.some(k=>!["authorisedAt","mode","account","sessionId","url","subscriptionId","cancelAt","cancelledAt","verifiedAt","uncertain"].includes(k)))throw Error();
    db.prepare("UPDATE customer_subscriptions SET "+keys.map(k=>k+"=@"+k).join(",")+" WHERE id=@id").run({...fields,id});
  });
}
export function createSubscriptionOffer(input:{businessId:string;buyer:string;input:string;approved:boolean;independenceEvidence?:string}){
  if(input.approved!==true || !commercialEnabled())throw Error("Owner approval and commercial authority are required.");
  const buyer=salesEmail(input.buyer);
  if(typeof input.input!=="string" || Buffer.byteLength(input.input)>65536)throw Error("Invalid input.");
  const business=readSales(db=>exists(db,"business_copies")?
    db.prepare<[string],{brand:string;template:string}>("SELECT brand,template FROM business_copies WHERE id=?").get(input.businessId):undefined);
  const seller=readFinanceProjection((_db,f)=>f.businessIdentity());
  const service=allServices.find(s=>s.id===business?.template);
  if(!business || !seller || !service || !approvedServiceIds().includes(service.id))throw Error("Choose an approved Business and service.");
  validateServiceInput(service.id,input.input);
  const evidence=typeof input.independenceEvidence==="string"?input.independenceEvidence.trim():"";
  if(evidence.length>200 || (evidence && buyer.toLowerCase()===seller.contact.toLowerCase()))throw Error("Check independent buyer evidence.");
  const t:Terms={serviceRevision:hash(JSON.stringify(service)),independenceEvidence:evidence||null,businessId:input.businessId,business:business.brand,seller:seller.name,abn:seller.abn,buyer,
    serviceId:service.id,scope:service.scope+" One output per month using the authorised input shown here.",
    amountCents:service.priceCents,currency:"AUD",interval:"month",input:input.input};
  config(t);const base=origin();
  const token=randomBytes(32).toString("hex"),id=randomUUID(),json=JSON.stringify(t);
  withSales(db=>db.transaction(()=>{
    schema(db);
    const prior=db.prepare<[string,string],{id:string}>(`SELECT id FROM customer_subscriptions
      WHERE json_extract(terms,'$.businessId')=? AND json_extract(terms,'$.buyer')=? AND cancelledAt IS NULL LIMIT 1`)
      .get(t.businessId,t.buyer);
    if(prior)throw Error("An open offer already exists for this buyer and Business.");
    db.prepare("INSERT INTO customer_subscriptions(id,tokenHash,terms,binding,createdAt) VALUES(?,?,?,?,?)")
      .run(id,hash(token),json,hash(json),Date.now());
  }).immediate());
  return {id,token,url:base+"/subscription#"+token};
}
function periods(id:string){
  return readSales(db=>exists(db,"subscription_periods")?db.prepare<[string],Period>(
    "SELECT * FROM subscription_periods WHERE offerId=? ORDER BY start").all(id):[])??[];
}
export function inspectSubscription(token:string){
  const row=byToken(token),t=terms(row);
  let available=false;try{config(t);available=true;}catch{}
  const {independenceEvidence:_,...visible}=t;
  return {...visible,status:row.cancelledAt?"cancelled":row.cancelAt?"cancellation pending":row.authorisedAt?"authorised":"awaiting authorisation",
    available,mode:row.mode,checkoutUrl:row.cancelAt?null:row.url,cancelAt:row.cancelAt,periods:periods(row.id).map(p=>({
      ...p,eligible:eligible(row,p,Date.now())}))};
}
function eligible(row:Row,p:Period,now:number){
  return row.mode==="live" && row.uncertain===0 && p.state==="settled" && p.refundedCents===0 && p.paidAt!==null && p.paidAt<=now &&
    p.start<=now && now<p.end && (!row.cancelAt || p.start<row.cancelAt);
}
function currentService(row:Row){
  const t=terms(row),service=allServices.find(s=>s.id===t.serviceId);
  return !!service && hash(JSON.stringify(service))===t.serviceRevision && approvedServiceIds().includes(t.serviceId);
}
function authority(row:Row){
  if(!commercialEnabled() || !currentService(row) || row.cancelAt || row.cancelledAt)
    throw Error("Recurring authority is unavailable.");
}
function checkSession(s:Record<string,any>,row:Row,c:Awaited<ReturnType<typeof verifyAccount>>){
  const t=terms(row);
  if(s.object!=="checkout.session" || !/^cs_(test|live)_[a-zA-Z0-9]+$/.test(s.id) ||
    s.livemode!==(c.mode==="live") || s.mode!=="subscription" || s.client_reference_id!==row.id ||
    s.metadata?.binding!==row.binding || s.customer_email?.toLowerCase()!==t.buyer ||
    (row.sessionId && s.id!==row.sessionId))throw Error("Checkout mismatch.");
}
export async function authoriseSubscription(token:string,approved:boolean){
  let row=byToken(token);
  if(approved!==true)throw Error("Explicit recurring authority required.");
  authority(row);
  const c=await verifyAccount(row);
  // Persist authority and the provider identity before any checkout creation.
  withSales(db=>db.transaction(()=>{
    const current=byId(row.id);
    if(current.cancelAt || current.cancelledAt)throw Error("Subscription stopped.");
    if(!current.authorisedAt)db.prepare("UPDATE customer_subscriptions SET authorisedAt=?,mode=?,account=? WHERE id=?")
      .run(Date.now(),c.mode,c.account,row.id);
  }).immediate());
  row=byId(row.id);
  if(row.sessionId)return inspectSubscription(token);
  if(Date.now()-row.authorisedAt!>=23*3600000)throw Error("Checkout creation needs manual reconciliation.");
  authority(byId(row.id));
  const s=await createSession(row,c);
  const stopped=withSales(db=>db.transaction(()=>{
    const current=byId(row.id);
    db.prepare("UPDATE customer_subscriptions SET sessionId=?,url=? WHERE id=?")
      .run(s.id,current.cancelAt?null:s.url,row.id);
    return !!current.cancelAt;
  }).immediate());
  if(stopped){
    await cancelOffer(byId(row.id));
    throw Error("Subscription stopped.");
  }
  return inspectSubscription(token);
}
async function createSession(row:Row,c:Awaited<ReturnType<typeof verifyAccount>>){
  const t=terms(row),base=origin();
  if(Date.now()-row.authorisedAt!>=23*3600000)throw Error("Checkout creation needs manual reconciliation.");
  const data=new URLSearchParams({mode:"subscription",success_url:base+"/payment-return",cancel_url:base+"/payment-return",
    client_reference_id:row.id,customer_email:t.buyer,"line_items[0][quantity]":"1",
    "line_items[0][price_data][currency]":"aud","line_items[0][price_data][unit_amount]":String(t.amountCents),
    "line_items[0][price_data][recurring][interval]":"month",
    "line_items[0][price_data][product_data][name]":t.business+" · "+t.serviceId,
    "metadata[binding]":row.binding,"subscription_data[metadata][binding]":row.binding,
    "subscription_data[metadata][offer]":row.id});
  const s=await stripe(c.key,"checkout/sessions",data,"mako-subscription-"+row.id);
  checkSession(s,row,c);
  if(typeof s.url!=="string" || new URL(s.url).origin!=="https://checkout.stripe.com")throw Error("Invalid checkout URL.");
  return s;
}
function validId(value:unknown,prefix:string):value is string{
  return typeof value==="string" && new RegExp("^"+prefix+"_[a-zA-Z0-9]+$").test(value);
}
async function subscription(row:Row,c:Awaited<ReturnType<typeof verifyAccount>>){
  if(!row.sessionId)throw Error("Checkout has not been confirmed.");
  const session=await stripe(c.key,"checkout/sessions/"+row.sessionId);
  checkSession(session,row,c);
  if(session.status!=="complete" || session.customer_details?.email?.toLowerCase()!==terms(row).buyer)
    throw Error("Buyer checkout is not confirmed.");
  if(!validId(session.subscription,"sub"))throw Error("Subscription not yet confirmed.");
  const id=session.subscription;
  if(row.subscriptionId && row.subscriptionId!==id)throw Error("Conflicting subscription.");
  const s=await stripe(c.key,"subscriptions/"+id);
  const t=terms(row),item=s.items?.data?.[0],price=item?.price;
  if(s.object!=="subscription" || s.id!==id || s.livemode!==(c.mode==="live") ||
    s.metadata?.binding!==row.binding || s.metadata?.offer!==row.id || !validId(s.customer,"cus") ||
    session.customer!==s.customer || s.items?.has_more || s.items?.data?.length!==1 || item.quantity!==1 ||
    !validId(price?.id,"price") || price?.unit_amount!==t.amountCents || price.currency!=="aud" || price.recurring?.interval!=="month" ||
    price.recurring?.interval_count!==1)throw Error("Subscription terms mismatch.");
  if(!row.subscriptionId)update(row.id,{subscriptionId:id});
  return s;
}
export async function cancelSubscription(token:string,approved:boolean){
  const row=byToken(token);
  if(approved!==true || !row.authorisedAt)throw Error("Confirm cancellation.");
  await cancelOffer(row);
  return inspectSubscription(token);
}
export async function cancelSubscriptionOffer(id:string,approved:boolean){
  if(approved!==true)throw Error("Confirm cancellation.");
  const row=byId(id);
  await cancelOffer(row);
}
async function cancelOffer(row:Row){
  if(!row.authorisedAt){
    update(row.id,{cancelAt:Date.now(),cancelledAt:Date.now()});
    return;
  }
  // A recorded request stops new release immediately for later periods, even if the provider times out.
  if(!row.cancelAt)update(row.id,{cancelAt:Date.now()});
  const c=await verifyAccount(row);
  if(!row.sessionId){
    // Recover the original creation identity before expiring an unacknowledged checkout.
    const recovered=await createSession(row,c);
    update(row.id,{sessionId:recovered.id,url:null});
    row=byId(row.id);
  }
  const session=await stripe(c.key,"checkout/sessions/"+row.sessionId);
  checkSession(session,row,c);
  if(session.status==="open"){
    const expired=await stripe(c.key,"checkout/sessions/"+row.sessionId+"/expire",new URLSearchParams(),"mako-expire-"+row.id);
    if(expired.id!==row.sessionId || expired.status!=="expired")throw Error("Checkout cancellation needs reconciliation.");
    update(row.id,{cancelledAt:Date.now()});
    return;
  }
  if(session.status==="expired"){
    update(row.id,{cancelledAt:Date.now()});
    return;
  }
  const s=await subscription(byId(row.id),c);
  if(s.cancel_at_period_end!==true && s.status!=="canceled"){
    const result=await stripe(c.key,"subscriptions/"+s.id,new URLSearchParams({cancel_at_period_end:"true"}),"mako-cancel-"+row.id);
    if(result.id!==s.id || result.cancel_at_period_end!==true)throw Error("Cancellation needs reconciliation.");
  }
  update(row.id,{cancelledAt:Date.now()});
}

async function observePeriods(row:Row){
  const c=await verifyAccount(row);
  const s=await subscription(row,c),t=terms(row);
  const list=await stripe(c.key,"invoices?subscription="+s.id+"&limit=100");
  if(list.object!=="list" || !Array.isArray(list.data) || list.has_more!==false)throw Error("Invoice history needs review.");
  const observed:Period[]=[];
  for(const inv of list.data as Record<string,any>[]){
    const line=inv.lines?.data?.[0];
    if(inv.object!=="invoice" || !validId(inv.id,"in") || inv.subscription!==s.id || inv.customer!==s.customer ||
      inv.livemode!==(c.mode==="live") || inv.currency!=="aud" || inv.total!==t.amountCents ||
      inv.lines?.has_more || inv.lines?.data?.length!==1 || line?.type!=="subscription" || line.proration!==false ||
      line.price?.id!==s.items.data[0].price.id || line.amount!==t.amountCents ||
      !Number.isSafeInteger(line.period?.start) || !Number.isSafeInteger(line.period?.end) ||
      line.period.end<=line.period.start || line.period.start*1000<Math.floor(row.authorisedAt!/1000)*1000)
      throw Error("Invoice terms mismatch.");
    const p:Period={invoiceId:inv.id,subscriptionId:s.id,chargeId:null,paymentId:null,start:line.period.start*1000,
      end:line.period.end*1000,amountCents:t.amountCents,refundedCents:0,state:"failed",paidAt:null};
    if(inv.status==="paid" && inv.paid===true && inv.amount_paid===t.amountCents){
      if(!validId(inv.charge,"ch"))throw Error("Invoice charge missing.");
      const ch=await stripe(c.key,"charges/"+inv.charge);
      if(ch.object!=="charge" || ch.id!==inv.charge || ch.invoice!==inv.id || ch.customer!==s.customer ||
        ch.livemode!==(c.mode==="live") || ch.currency!=="aud" || ch.amount!==t.amountCents ||
        ch.amount_captured!==t.amountCents || ch.captured!==true || ch.paid!==true ||
        !Number.isSafeInteger(ch.created) || ch.created*1000<row.authorisedAt! - 999 || ch.created*1000>Date.now() ||
        typeof ch.disputed!=="boolean" ||
        !Number.isSafeInteger(ch.amount_refunded) || ch.amount_refunded<0 || ch.amount_refunded>t.amountCents ||
        !validId(ch.balance_transaction,"txn") || !validId(ch.payment_intent,"pi") || inv.payment_intent!==ch.payment_intent)throw Error("Charge mismatch.");
      const balance=await stripe(c.key,"balance_transactions/"+ch.balance_transaction);
      if(balance.object!=="balance_transaction" || balance.id!==ch.balance_transaction || balance.source!==ch.id ||
        balance.amount!==t.amountCents || balance.currency!=="aud")throw Error("Settlement mismatch.");
      p.chargeId=ch.id;p.paymentId=ch.payment_intent;p.paidAt=ch.created*1000;p.refundedCents=ch.amount_refunded;
      p.state=ch.disputed?"disputed":ch.amount_refunded>0?"refunded":balance.status==="available"?"settled":"held";
    }else if(inv.status==="open" && inv.attempted===false)p.state="held";
    observed.push(p);
  }
  withSales(db=>db.transaction(()=>{
    schema(db);
    const current=byId(row.id);
    // A slower poll must never replace a newer observation.
    if(current.revision!==row.revision)throw Error("Concurrent verification needs reconciliation.");
    const previous=db.prepare<[string],{invoiceId:string}>("SELECT invoiceId FROM subscription_periods WHERE offerId=?").all(row.id);
    if(previous.some(p=>!observed.some(o=>o.invoiceId===p.invoiceId)))throw Error("Invoice history is incomplete.");
    for(const p of observed){
      const prior=db.prepare<[string],Period>("SELECT * FROM subscription_periods WHERE invoiceId=?").get(p.invoiceId);
      if(prior && (prior.subscriptionId!==p.subscriptionId || prior.start!==p.start || prior.end!==p.end ||
        prior.amountCents!==p.amountCents || (prior.chargeId && prior.chargeId!==p.chargeId)))
        throw Error("Conflicting period evidence.");
      // A stale provider response cannot erase a known refund.
      if(prior && p.refundedCents<prior.refundedCents)throw Error("Conflicting refund evidence.");
      const evidence=JSON.stringify(p);
      if(!prior || JSON.stringify({invoiceId:prior.invoiceId,subscriptionId:prior.subscriptionId,chargeId:prior.chargeId,paymentId:prior.paymentId,
        start:prior.start,end:prior.end,amountCents:prior.amountCents,refundedCents:prior.refundedCents,
        state:prior.state,paidAt:prior.paidAt})!==evidence){
        db.prepare(`INSERT INTO subscription_periods(invoiceId,subscriptionId,chargeId,paymentId,start,end,amountCents,refundedCents,state,paidAt,offerId)
          VALUES(@invoiceId,@subscriptionId,@chargeId,@paymentId,@start,@end,@amountCents,@refundedCents,@state,@paidAt,@offerId)
          ON CONFLICT(invoiceId) DO UPDATE SET chargeId=excluded.chargeId,paymentId=excluded.paymentId,refundedCents=excluded.refundedCents,
            state=excluded.state,paidAt=excluded.paidAt`).run({...p,offerId:row.id});
        db.prepare("INSERT INTO subscription_observations(offerId,invoiceId,at,evidence) VALUES(?,?,?,?)")
          .run(row.id,p.invoiceId,Date.now(),evidence);
      }
    }
    if(current.uncertain || current.verifiedAt===null)
      db.prepare("INSERT INTO subscription_observations(offerId,invoiceId,at,evidence) VALUES(?,?,?,?)")
        .run(row.id,"",Date.now(),JSON.stringify({verified:true}));
    db.prepare("UPDATE customer_subscriptions SET verifiedAt=?,uncertain=0,revision=revision+1 WHERE id=?").run(Date.now(),row.id);
  }).immediate());
}

// Poll only authorised subscriptions with an existing checkout. A failed check
// suspends release until a later successful verification.
function markUncertain(id:string){
  withSales(db=>db.transaction(()=>{
    db.prepare("UPDATE customer_subscriptions SET uncertain=1,revision=revision+1 WHERE id=?").run(id);
    db.prepare("INSERT INTO subscription_observations(offerId,invoiceId,at,evidence) VALUES(?,?,?,?)")
      .run(id,"",Date.now(),JSON.stringify({verified:false}));
  }).immediate());
}
export async function refreshSubscriptions(limit=1){
  if(!Number.isSafeInteger(limit) || limit<1 || process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN ||
    process.env.ARCHIPELAGO_FIXTURE_URL || fleetPaused() ||
    !readSales(db=>exists(db,"customer_subscriptions")))return {refreshed:0,failed:0};
  const rows=withSales(db=>db.transaction(()=>{
    if(!exists(db,"customer_subscriptions"))return [];
    schema(db);
    db.exec("CREATE TABLE IF NOT EXISTS subscription_polls(offerId TEXT PRIMARY KEY,at INTEGER NOT NULL)");
    const selected=db.prepare<[number,number],Row>(`SELECT s.* FROM customer_subscriptions s
      LEFT JOIN subscription_polls p ON p.offerId=s.id WHERE s.sessionId IS NOT NULL
      AND MAX(COALESCE(s.verifiedAt,0),COALESCE(p.at,0))<=?
      ORDER BY MAX(COALESCE(s.verifiedAt,0),COALESCE(p.at,0)),s.createdAt LIMIT ?`).all(Date.now()-60000,Math.min(limit,20));
    const claim=db.prepare("INSERT INTO subscription_polls VALUES(?,?) ON CONFLICT(offerId) DO UPDATE SET at=excluded.at");
    for(const row of selected)claim.run(row.id,Date.now());
    return selected;
  }).immediate());
  let refreshed=0,failed=0;
  for(const row of rows){
    try{await observePeriods(row);refreshed++;}
    catch{markUncertain(row.id);failed++;}
  }
  return {refreshed,failed};
}
export function subscriptionReceipts(){
  return readSales(db=>{
    if(!exists(db,"customer_subscriptions"))return [];
    const rows=db.prepare<[],Row>("SELECT * FROM customer_subscriptions ORDER BY createdAt").all();
    return rows.flatMap(row=>periods(row.id).map(p=>{
      const confirmed=row.uncertain || !["settled","refunded"].includes(p.state)?0:p.amountCents-p.refundedCents;
      return {offerId:row.id,businessId:terms(row).businessId,
      business:terms(row).business,seller:terms(row).abn,currency:"AUD" as const,mode:row.mode,
      ...p,netCents:row.mode==="live"?confirmed:0,simulatedNetCents:row.mode==="test"?confirmed:0,
      eligible:eligible(row,p,Date.now())};
    }));
  })??[];
}
export function subscriptionOffers(){
  return readSales(db=>exists(db,"customer_subscriptions")?
    db.prepare<[],Row>("SELECT * FROM customer_subscriptions ORDER BY createdAt DESC").all().map(row=>({
      id:row.id,...terms(row),input:undefined,independenceEvidence:undefined,mode:row.mode,authorisedAt:row.authorisedAt,cancelAt:row.cancelAt,
      cancelledAt:row.cancelledAt,uncertain:!!row.uncertain,periods:periods(row.id)
    })):[])??[];
}

// Cohorts use the first paid period's UTC month. A buyer becomes eligible
// when that period ends, including buyers who cancelled. Refunds and disputes
// revise the observed totals. Test accounts never contribute to live cohorts.
export function subscriptionRetention(now=Date.now()){
  return readSales(db=>{
    const empty={cohorts:[],arrangements:[]};
    if(!exists(db,"customer_subscriptions"))return empty;
    const rows=db.prepare<[],Row>("SELECT * FROM customer_subscriptions ORDER BY createdAt,id").all();
    const releases=new Map((exists(db,"subscription_releases")?
      db.prepare<[],{invoiceId:string;at:number}>("SELECT invoiceId,at FROM subscription_releases").all():[])
      .filter(r=>r.at<=now).map(r=>[r.invoiceId,r.at]));
    const byOffer=new Map<string,Period[]>();
    if(exists(db,"subscription_periods")){
      for(const p of db.prepare<[],Period & {offerId:string}>("SELECT * FROM subscription_periods ORDER BY start").all()){
        const list=byOffer.get(p.offerId)??[];list.push(p);byOffer.set(p.offerId,list);
      }
    }
    const arrangements=rows.map(row=>{
      const t=terms(row);
      const confirmed=!!row.authorisedAt && row.authorisedAt<=now && !!row.verifiedAt &&
        row.verifiedAt<=now && !row.uncertain && !!row.sessionId;
      const items=(byOffer.get(row.id)??[]).map(p=>{
        const elapsed=p.start<=now && p.paidAt!==null && p.paidAt<=now;
        const settled=confirmed && elapsed && ["settled","refunded"].includes(p.state);
        const beforeCancellation=!row.cancelAt || p.start<row.cancelAt;
        const releasedAt=releases.get(p.invoiceId)??null;
        return {...p,releasedAt,renewalStopped:!!row.cancelAt && row.cancelAt<=now,
          netCents:settled && beforeCancellation?p.amountCents-p.refundedCents:0,
          observedPaid:confirmed && elapsed && beforeCancellation && ["settled","refunded","disputed"].includes(p.state),elapsed};
      });
      return {id:row.id,businessId:t.businessId,mode:row.mode,consentedAt:row.authorisedAt,
        cancelAt:row.cancelAt,independent:!!t.independenceEvidence,buyer:t.buyer,periods:items};
    });
    type Arrangement=typeof arrangements[number];
    const buyers=new Map<string,{first:Arrangement["periods"][number];periods:Arrangement["periods"];
      cancelled:boolean;businessId:string;mode:"live"|"test"}>();
    for(const a of arrangements){
      if(!a.mode || (a.mode==="live" && !a.independent) || !a.consentedAt || a.consentedAt>now)continue;
      const key=JSON.stringify([a.businessId,a.mode,a.buyer]);
      const paid=a.periods.filter(p=>p.observedPaid);
      if(!paid.length)continue;
      const existing=buyers.get(key);
      if(existing){
        existing.periods.push(...paid);
        if(paid[0].start<existing.first.start)existing.first=paid[0];
        existing.cancelled ||= !!a.cancelAt && a.cancelAt<=now;
      }else buyers.set(key,{first:paid[0],periods:[...paid],cancelled:!!a.cancelAt && a.cancelAt<=now,
        businessId:a.businessId,mode:a.mode});
    }
    const groups=new Map<string,{businessId:string;currency:"AUD";mode:"live"|"test";month:string;
      paidBuyers:number;eligibleBuyers:number;retainedBuyers:number;cancelledBuyers:number;
      activeBuyers:number;settledPeriods:number;deliveredPeriods:number;netCents:number;largestBuyerCents:number}>();
    for(const buyer of buyers.values()){
      const month=new Date(buyer.first.start).toISOString().slice(0,7);
      const key=JSON.stringify([buyer.businessId,buyer.mode,month]);
      const g=groups.get(key)??{businessId:buyer.businessId,currency:"AUD" as const,mode:buyer.mode,month,
        paidBuyers:0,eligibleBuyers:0,retainedBuyers:0,cancelledBuyers:0,activeBuyers:0,settledPeriods:0,
        deliveredPeriods:0,netCents:0,largestBuyerCents:0};
      const valid=buyer.periods.filter(p=>p.netCents>0);
      const firstPaid=buyer.first.netCents>0;
      const due=firstPaid && buyer.first.end<=now;
      const net=valid.reduce((sum,p)=>sum+p.netCents,0);
      if(firstPaid)g.paidBuyers++;
      if(due)g.eligibleBuyers++;
      if(due && valid.some(p=>p.invoiceId!==buyer.first.invoiceId && p.start>=buyer.first.end))g.retainedBuyers++;
      if(firstPaid && buyer.cancelled)g.cancelledBuyers++;
      if(firstPaid && valid.some(p=>!p.renewalStopped && p.start<=now && now<p.end))g.activeBuyers++;
      g.settledPeriods+=valid.length;
      g.deliveredPeriods+=valid.filter(p=>p.releasedAt!==null).length;
      g.netCents+=net;g.largestBuyerCents=Math.max(g.largestBuyerCents,net);
      groups.set(key,g);
    }
    return {cohorts:[...groups.values()],arrangements:arrangements.map(({buyer,independent,...a})=>({...a,independent}))};
  })??{cohorts:[],arrangements:[]};
}
export async function downloadSubscription(token:string,invoiceId:string){
  let row=byToken(token);
  // Recheck settlement immediately before releasing the output.
  try{await observePeriods(row);}catch(error){markUncertain(row.id);throw error;}
  row=byId(row.id);
  const p=periods(row.id).find(p=>p.invoiceId===invoiceId);
  if(!p || !eligible(row,p,Date.now()) || !commercialEnabled() || !currentService(row))
    throw Error("This period is unavailable.");
  const t=terms(row),file=fulfilService(t.serviceId,t.input);
  if(!verifyService(t.serviceId,t.input,file))throw Error("Output verification failed.");
  // Record the verified output made available to this buyer. This is release
  // evidence and does not establish that the buyer received or accepted it.
  withSales(db=>db.transaction(()=>{
    const current=byId(row.id);
    const period=periods(row.id).find(item=>item.invoiceId===invoiceId);
    if(current.revision!==row.revision || !period || !eligible(current,period,Date.now()))
      throw Error("This period is unavailable.");
    schema(db);
    db.prepare("INSERT OR IGNORE INTO subscription_releases VALUES(?,?,?,?)")
      .run(invoiceId,row.id,Date.now(),hash(file.content));
  }).immediate());
  return file;
}

export function subscriptionBusinesses(){
  return readSales(db=>exists(db,"business_copies")?db.prepare<[],{id:string;brand:string;template:string}>(
    "SELECT id,brand,template FROM business_copies ORDER BY brand").all().flatMap(b=>{
      const service=allServices.find(s=>s.id===b.template && approvedServiceIds().includes(s.id));
      return service?[{...b,amountCents:service.priceCents,scope:service.scope}]:[];
    }):[])??[];
}
export async function refreshSubscription(token:string){
  const row=byToken(token);
  if(!row.sessionId)throw Error("No checkout to verify.");
  try{await observePeriods(row);}catch(error){markUncertain(row.id);throw error;}
  return inspectSubscription(token);
}

// The common payment ledger consumes this as-of projection. Each Stripe
// invoice is one economic payment, with its own immutable observation history.
export function subscriptionPayments(now:number,reference?:string){
  return readSales(db=>{
    if(!exists(db,"customer_subscriptions") || !exists(db,"subscription_observations"))return [];
    const offers=db.prepare<[],Row>("SELECT * FROM customer_subscriptions WHERE mode='live'").all();
    const observations=db.prepare<[number],{offerId:string;invoiceId:string;at:number;evidence:string}>(
      "SELECT * FROM subscription_observations WHERE at<=? ORDER BY id").all(now);
    const result:import("./customer-payment-ledger.js").CustomerPayment[]=[];
    for(const row of offers){
      const t=terms(row), events=observations.filter(o=>o.offerId===row.id);
      let verified=false;
      const groups=new Map<string,{at:number;p:Period}[]>();
      for(const e of events){
        const value=JSON.parse(e.evidence) as Period|{verified:boolean};
        if("verified" in value){verified=value.verified;continue;}
        const list=groups.get(e.invoiceId)??[];list.push({at:e.at,p:value});groups.set(e.invoiceId,list);
      }
      for(const [invoiceId,history] of groups){
        if(reference && reference!==invoiceId)continue;
        const last=history.at(-1)!,p=last.p;
        if(!p.paymentId || p.paidAt===null || p.paidAt>now || p.start>now)continue;
        const state=verified?(p.state==="failed"?"unverified":p.state):"unverified";
        const netCents=state==="settled" || state==="refunded"?p.amountCents-p.refundedCents:0;
        const mapped=history.map(({at,p})=>({observedAt:at,
          state:(p.state==="failed"?"unverified":p.state) as import("./customer-payment-ledger.js").PaymentState,
          netCents:["settled","refunded"].includes(p.state)?p.amountCents-p.refundedCents:0}));
        if(!verified)mapped.push({observedAt:events.at(-1)?.at??now,state:"unverified",netCents:0});
        result.push({reference:invoiceId,business:t.business,cohort:t.businessId,sellerAbn:t.abn,currency:t.currency,
          amountCents:p.amountCents,refundedCents:p.refundedCents,reversedCents:0,netCents,paidAt:p.paidAt,
          observedAt:last.at,timePrecision:"instant",state,provider:"stripe",paymentId:p.paymentId,
          bankStatementId:null,feeCents:null,city:null,history:mapped,
          independentAt:t.independenceEvidence && row.createdAt<=now?row.createdAt:null,
          recurring:{offerId:row.id,start:p.start,end:p.end}});
      }
    }
    return result;
  })??[];
}
