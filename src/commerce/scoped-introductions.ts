import { buyingRequestRestriction, buyingRequestRestrictionInStore } from "./buying-request-restrictions.js";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { finderAssignment, managerQualificationById, managerQualifications } from "./customer-finder.js";
import { commercialEnabled, operationStore } from "./commercial-mandate.js";
import { communicationMandate } from "./communication-mandate.js";
import { channelEligibility } from "./communication-channel.js";
import { approvedServiceIds } from "./service-mandate.js";
import { allServices } from "./service-catalog.js";
import { fleetPaused } from "../state/fleet-state.js";
import { readFinanceOverview } from "../manual-finance.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { readSales, salesEmail, salesText } from "../sales-store.js";
import {
  queueCommunicationEffect, inspectCommunicationEffect, supersedeCommunicationEffect, dispatchCommunicationEffect,
  reconcileCommunicationEffect, communicationEffects, type EffectSpec, type EffectReceipt, type ResolveEffect
} from "./communication-effects.js";
import type { SalesLease } from "../dispatch-lock.js";
import { suppressBuyerContact } from "./portfolio-buyers.js";
import { sellerFor, copyFor, type Seller } from "./introduction-seller.js";


type Permission = {source?:string;identity?:string;businessId:string;buyerId:string;offerId:string;recipient:string;evidence:string;expiresAt:number;revision:number;enabled:number;sellerRevision:number};
const table=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS introduction_sellers(
    seq INTEGER PRIMARY KEY,businessId TEXT NOT NULL,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS introduction_permissions(
    seq INTEGER PRIMARY KEY,businessId TEXT NOT NULL,buyerId TEXT NOT NULL,body TEXT NOT NULL);`);
}
function permissionFor(businessId:string,buyerId:string):Permission|undefined {
  return operationStore(false,db=>table(db,"introduction_permissions")?
    JSON.parse((db.prepare<[string,string],{body:string}>("SELECT body FROM introduction_permissions WHERE businessId=? AND buyerId=? ORDER BY seq DESC LIMIT 1").get(businessId,buyerId)?.body)??"null")??undefined:undefined);
}
// The Owner explicitly binds the operating Business to its seller copy. A
// discovery source binding grants access to evidence, never seller ownership.
export function bindIntroductionSeller(input:Record<string,unknown>){
  if(input.confirmed!==true || typeof input.businessId!=="string" || typeof input.copyId!=="string")
    throw Error("Confirm the Business and its seller.");
  if(!finderAssignment(input.businessId))throw Error("Unknown operating Business.");
  const copy=copyFor(input.copyId);
  if(!copy || !approvedServiceIds().includes(copy.template))throw Error("Choose an approved seller with a bound inbox.");
  const scope=communicationMandate().scopes.find(s=>s.businessId===input.businessId && s.seller===copy.account && s.enabled && s.scope.offerId===copy.template);
  if(!scope)throw Error("Approve the Business communication scope first.");
  const businessId=input.businessId, prior=sellerFor(businessId);
  if((prior?.revision??0)!==Number(input.revision??0))throw Error("Seller binding changed.");
  if(prior) for(const effect of communicationEffects().filter(e=>e.spec.businessId===businessId &&
    e.spec.slot.startsWith("intro:") && ["queued","blocked"].includes(e.state)))
    supersedeCommunicationEffect(businessId,effect.spec.seller,effect.spec.slot);
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const current=sellerFor(businessId);
      if((current?.revision??0)!==Number(input.revision??0))throw Error("Seller binding changed.");
      const all=db.prepare<[],{body:string}>("SELECT body FROM introduction_sellers ORDER BY seq").all();
      const latest=new Map<string,Seller>();
      for(const r of all){const s=JSON.parse(r.body) as Seller;latest.set(s.businessId,s);}
      if([...latest.values()].some(s=>s.enabled && s.copyId===copy.id && s.businessId!==businessId))
        throw Error("This seller belongs to another Business.");
      const next:Seller={businessId,copyId:copy.id,seller:copy.account,offerId:copy.template,revision:(current?.revision??0)+1,enabled:1};
      db.prepare("INSERT INTO introduction_sellers(businessId,body) VALUES(?,?)").run(businessId,JSON.stringify(next));
      return next;
    }).immediate();
  });
}
function slot(businessId:string,buyerId:string){
  return "intro:"+createHash("sha256").update(JSON.stringify([businessId,buyerId])).digest("hex");
}
function invalidate(businessId:string,buyerId:string){
  const s=sellerFor(businessId);
  if(!s)return;
  const key=slot(businessId,buyerId);
  const effect=communicationEffects().find(e=>e.spec.businessId===businessId && e.spec.seller===s.seller && e.spec.slot===key);
  if(effect && ["queued","blocked"].includes(effect.state))supersedeCommunicationEffect(businessId,s.seller,key);
}
// A named recipient's permission is separately attested by the Owner. Public
// addresses, source licences and qualification scores never supply this fact.
export function recordIntroductionPermission(input:Record<string,unknown>){
  if(input.confirmed!==true || typeof input.businessId!=="string" || typeof input.buyerId!=="string" ||
     typeof input.offerId!=="string")throw Error("Confirm the recipient's permission for this offer.");
  const f=finderAssignment(input.businessId);
  const buyer=f && managerQualificationById(f.businessId,f.managerId,input.buyerId,input.offerId);
  if(!f || !buyer || buyer.qualification.state!=="qualified" || buyer.evidence.contact==="denied")
    throw Error("Choose a currently qualified scoped buyer.");
  const recipient=salesEmail(input.recipient);
  if(buyingRequestRestriction({businessId:f.businessId,...buyer.evidence,recipient}))throw Error("Commercial contact prohibited.");
  const evidence=salesText(input.evidence,"recipient permission evidence",600);
  const expiresAt=Number(input.expiresAt);
  if(!Number.isSafeInteger(expiresAt) || expiresAt<=Date.now())throw Error("Choose a future permission expiry.");
  const seller=sellerFor(f.businessId);
  if(!seller?.enabled || seller.offerId!==input.offerId)throw Error("Bind the Business seller first.");
  invalidate(f.businessId,input.buyerId);
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const old=permissionFor(f.businessId,input.buyerId as string);
      const next:Permission={businessId:f.businessId,buyerId:input.buyerId as string,offerId:input.offerId as string,
        source:buyer.evidence.source,identity:buyer.evidence.identity,recipient,evidence,expiresAt,revision:(old?.revision??0)+1,enabled:1,sellerRevision:seller.revision};
      db.prepare("INSERT INTO introduction_permissions(businessId,buyerId,body) VALUES(?,?,?)")
        .run(next.businessId,next.buyerId,JSON.stringify(next));
      return next;
    }).immediate();
  });
}
export function revokeIntroductionPermission(businessId:string,buyerId:string,confirmed:boolean){
  if(confirmed!==true)throw Error("Confirm withdrawal.");
  const old=permissionFor(businessId,buyerId);
  if(!old?.enabled)throw Error("No permission to withdraw.");
  invalidate(businessId,buyerId);
  suppressBuyerContact(old.recipient);
  return operationStore(true,db=>{
    schema(db);
    const next={...old,enabled:0,revision:old.revision+1};
    db.prepare("INSERT INTO introduction_permissions(businessId,buyerId,body) VALUES(?,?,?)").run(businessId,buyerId,JSON.stringify(next));
    return next;
  });
}
// A buyer-level introduction slot is stable across requests. The permission
// inside it must never move to a different purchase as the ranking changes.
function stalePermission(p:Permission,source:string){
  if(p.source)return p.source!==source || !!buyingRequestRestriction(p);
  // Legacy grants did not pin a source. A denied earlier request for this
  // buyer and offer makes the old grant ambiguous until freshly attested.
  return operationStore(false,db=>{
    if(!table(db,"buying_request_restrictions") || !table(db,"finder_qualification_sources"))return false;
    const rows=db.prepare<[string,string,string],{evidence:string}>(`SELECT evidence FROM finder_qualification_sources
      WHERE businessId=? AND buyer=? AND json_extract(evidence,'$.offerId')=?`).all(p.businessId,p.buyerId,p.offerId);
    return rows.some(r=>!!buyingRequestRestrictionInStore(db,{...JSON.parse(r.evidence),businessId:p.businessId}));
  });
}
function plan(businessId:string,buyerId:string,now=Date.now()):EffectSpec{
  const f=finderAssignment(businessId), seller=sellerFor(businessId), permission=permissionFor(businessId,buyerId);
  if(!f || f.status!=="active" || !seller?.enabled || !permission?.enabled || permission.expiresAt<=now ||
    permission.offerId!==seller.offerId || permission.sellerRevision!==seller.revision)
    throw Error("Current Business, seller or recipient permission is unavailable.");
  const buyer=managerQualificationById(businessId,f.managerId,buyerId,seller.offerId,now);
  if(!buyer || buyer.qualification.state!=="qualified" || buyer.evidence.contact==="denied")
    throw Error("The buyer is no longer qualified.");
  if(stalePermission(permission,buyer.evidence.source) ||
    buyingRequestRestriction({businessId,...buyer.evidence,recipient:permission.recipient}))
    throw Error("Commercial contact is restricted or permission belongs to another request.");
  const copy=copyFor(seller.copyId);
  const service=allServices.find(s=>s.id===seller.offerId);
  if(!copy || copy.account!==seller.seller || copy.template!==seller.offerId || !service ||
    !approvedServiceIds().includes(seller.offerId))throw Error("The seller or approved offer changed.");
  return {businessId,seller:seller.seller,offerId:seller.offerId,recipient:permission.recipient,
    messageClass:"introduction",mailbox:seller.seller,threadId:null,replyId:null,slot:slot(businessId,buyerId),
    subject:"["+copy.brand+"] "+service.name,
    body:[copy.brand+" · "+seller.seller,
      "Hello, we can help with your request for "+service.name+".",
      service.scope+" Fixed price A$"+(service.priceCents/100).toFixed(2)+".",
      "Please reply if you would like to discuss the inputs. Reply stop to opt out."].join("\n\n")};
}
export const resolveIntroduction:ResolveEffect=(db,spec,now=Date.now())=>{
  const seller=sellerFor(spec.businessId);
  if(!seller)throw Error("No seller binding.");
  // Resolve the stable slot against the scoped permission records.
  const id=operationStore(false,db=>table(db,"introduction_permissions")?
    db.prepare<[string],{buyerId:string}>("SELECT DISTINCT buyerId FROM introduction_permissions WHERE businessId=?")
      .all(spec.businessId).find(r=>slot(spec.businessId,r.buyerId)===spec.slot)?.buyerId:undefined);
  if(!id)throw Error("Unknown introduction.");
  if(table(db,"communication_effects") && db.prepare(`SELECT 1 FROM communication_effects
    WHERE businessId=? AND recipient=? AND json_extract(spec,'$.messageClass')='introduction'
    AND state IN ('sending','unconfirmed','sent') LIMIT 1`).get(spec.businessId,spec.recipient))
    throw Error("This recipient already has an introduction or an unconfirmed send.");
  const expected=plan(spec.businessId,id,now);
  const matches=(Object.keys(expected) as (keyof EffectSpec)[]).every(k=>expected[k]===spec[k]);
  const scope=communicationMandate().scopes.find(s=>s.businessId===spec.businessId && s.seller===spec.seller);
  const channel=channelEligibility(spec.businessId,spec.seller,spec.offerId,scope?.revision??0);
  const box=businessSalesStatus(),budget=readFinanceOverview(null).budget;
  const suppressed=readSales(db=>!!db.prepare("SELECT 1 FROM sales_suppressed WHERE email=?").get(spec.recipient) ||
    !!db.prepare("SELECT 1 FROM sales_leads WHERE lower(email)=? AND stage='declined'").get(spec.recipient))??true;
  const f=finderAssignment(spec.businessId)!;
  const buyer=managerQualificationById(spec.businessId,f.managerId,id,spec.offerId,now)!;
  const permission=permissionFor(spec.businessId,id)!;
  return {businessId:spec.businessId,seller:spec.seller,offerId:spec.offerId,recipient:spec.recipient,
    channel:"email",messageClass:spec.messageClass,permission:"confirmed",...channel,
    disclosure:spec.body.includes(spec.seller) && spec.body.includes("Reply stop to opt out."),
    owned:box.mailboxActive && box.pollComplete && !box.pollError && now-box.lastPoll<=15*60_000 &&
      box.email===spec.seller && spec.mailbox===spec.seller,
    optedOut:suppressed,termsUnchanged:matches,
    fundsAvailable:budget.configured && budget.reserveShortfallCents===0 && budget.availableCents>0 &&
      !box.pending && box.reservedMills+box.costs.send<=box.allowanceMills,
    lockdownClear:!fleetPaused() && commercialEnabled(),
    introduction:{buyerId:id,source:buyer.evidence.source,observedAt:buyer.evidence.observedAt,
      permissionRevision:permission.revision,permissionEvidence:permission.evidence,
      permissionExpiresAt:permission.expiresAt,sellerBindingRevision:seller.revision}};
};

export type ScopedIntroductionInspection={
  status:"eligible"|"held"|"denied";buyerRef:string;sourceRef:string;
  permission:{status:"current"|"missing"|"stale"|"revoked";revision:number|null};
  restrictions:{status:"clear"|"denied"|"unavailable";ref:string|null};
  authority:{status:"current"|"missing"|"out-of-scope";revision:number|null};
  sellerBinding:{status:"current"|"missing";revision:number|null};
  reasons:string[];
};
/** Resolve today's introduction authority without writing an effect or claiming capacity. */
export function inspectScopedIntroduction(businessId:string,buyerId:string,source:string,offerId:string,
  now=Date.now()):ScopedIntroductionInspection{
  if(!businessId||!buyerId||!source||!offerId||!Number.isSafeInteger(now)||now<=0)
    throw Error("Choose a valid scoped introduction and time.");
  const buyerRef=`buyer:${buyerId}`,sourceRef=`buying-source:${createHash("sha256").update(source).digest("hex")}`;
  const permission=permissionFor(businessId,buyerId),seller=sellerFor(businessId);
  const base:ScopedIntroductionInspection={status:"held",buyerRef,sourceRef,
    permission:{status:"missing",revision:null},restrictions:{status:"unavailable",ref:null},
    authority:{status:"missing",revision:null},sellerBinding:{status:seller?.enabled?"current":"missing",revision:seller?.revision??null},reasons:[]};
  const f=finderAssignment(businessId);
  if(!f || f.status!=="active")base.reasons.push("Current Business operating authority is unavailable.");
  const buyer=f?.managerId?managerQualificationById(businessId,f.managerId,buyerId,offerId,now):undefined;
  if(!buyer || buyer.qualification.state!=="qualified" || buyer.evidence.source!==source ||
    buyer.evidence.offerId!==offerId){
    base.reasons.push("Current Buyer route fit does not match this request.");
  }
  if(permission && permission.enabled===1 && permission.expiresAt>now && permission.buyerId===buyerId &&
    permission.offerId===offerId && permission.source===source && permission.identity===buyer?.evidence.identity &&
    seller?.enabled===1 && permission.sellerRevision===seller.revision){
    base.permission={status:"current",revision:permission.revision};
  }else{
    base.permission={status:!permission?"missing":permission.enabled!==1?"revoked":"stale",revision:permission?.revision??null};
    base.reasons.push("Exact current recipient permission is missing or stale.");
  }
  if(buyer){
    const restriction=buyingRequestRestriction({businessId,...buyer.evidence,
      ...(permission?{recipient:permission.recipient}:{})});
    base.restrictions={status:restriction?"denied":"clear",ref:restriction?`buying-restriction:${createHash("sha256").update(JSON.stringify([businessId,buyerId,source,offerId])).digest("hex")}`:null};
    if(restriction){base.status="denied";base.reasons.push(restriction.label);}
  }
  const mandate=communicationMandate().scopes.find(row=>row.businessId===businessId && row.seller===seller?.seller && row.enabled);
  if(mandate){
    base.authority={status:mandate.scope.offerId===offerId && mandate.scope.recipients.includes(permission?.recipient??"") &&
      mandate.scope.classes.includes("introduction")?"current":"out-of-scope",revision:mandate.revision};
    if(base.authority.status!=="current")base.reasons.push("Current communication authority does not cover the exact recipient and purpose.");
  }else base.reasons.push("Current communication authority is unavailable.");
  if(!seller?.enabled || seller.offerId!==offerId)base.reasons.push("Current seller and offer binding is unavailable.");
  if(base.reasons.length)return base;
  try{
    const spec=plan(businessId,buyerId,now);
    const decision=inspectCommunicationEffect(spec,resolveIntroduction,now);
    const status=decision.evidence?.optedOut===true?"denied":decision.allowed?"eligible":"held";
    return {...base,status,reasons:decision.reasons};
  }catch(error){
    const message=error instanceof Error?error.message:"Current route evidence is unavailable.";
    return {...base,reasons:[message]};
  }
}
export type IntroductionAdapter={
  send:(lease:SalesLease,spec:EffectSpec,id:string)=>Promise<EffectReceipt>;
  confirm:(lease:SalesLease,spec:EffectSpec,id:string)=>Promise<EffectReceipt|null>;
};
export function prepareScopedIntroduction(businessId:string,buyerId:string){
  return queueCommunicationEffect(plan(businessId,buyerId),resolveIntroduction);
}
// Called under the shared Sales lease. A single tick has bounded work; each
// recipient has a stable slot even if its source observation changes.
export async function runScopedIntroductions(lease:SalesLease,adapter:IntroductionAdapter){
  for(const effect of communicationEffects().filter(e=>e.spec.slot.startsWith("intro:") && ["sending","unconfirmed"].includes(e.state))){
    try{if(businessSalesStatus().email===effect.spec.mailbox)
      await reconcileCommunicationEffect(lease,effect.id,(s,id)=>adapter.confirm(lease,s,id));}catch{/* retain original outcome */}
  }
  if(!commercialEnabled() || fleetPaused() || !communicationMandate().enabled)return;
  const sellers=operationStore(false,db=>table(db,"introduction_sellers")?
    [...new Set(db.prepare<[],{businessId:string}>("SELECT businessId FROM introduction_sellers").all().map(r=>r.businessId))]:[]);
  let attempts=0;
  for(const businessId of sellers){
    const f=finderAssignment(businessId),s=sellerFor(businessId);
    if(!f || !s?.enabled)continue;
    const ids=operationStore(false,db=>table(db,"introduction_permissions")?
      db.prepare<[string],{buyerId:string}>("SELECT DISTINCT buyerId FROM introduction_permissions WHERE businessId=?").all(businessId):[]);
    for(const {buyerId} of ids){
      if(attempts>=20)return;
      const existing=communicationEffects().find(e=>e.spec.businessId===businessId && e.spec.slot===slot(businessId,buyerId));
      if(existing && ["sent","sending","unconfirmed"].includes(existing.state))continue;
      if(existing && ["queued","blocked"].includes(existing.state)){
        const original=existing.evidence.introduction;
        if(original && buyingRequestRestriction({businessId,source:original.source,recipient:existing.spec.recipient,offerId:s.offerId})){
          invalidate(businessId,buyerId);
          continue;
        }
      }
      if(existing?.state==="blocked")continue;
      try{
        const spec=plan(businessId,buyerId);
        const effect=existing?.state==="queued"?existing:prepareScopedIntroduction(businessId,buyerId);
        attempts++;
        await dispatchCommunicationEffect(lease,effect.id,resolveIntroduction,(s,id)=>adapter.send(lease,s,id));
      }catch{/* ineligible work never reaches the provider */}
    }
  }
}
export function introductionReview(businessId:string,offset=0){
  const f=finderAssignment(businessId);
  if(!f)throw Error("Unknown Business.");
  const seller=sellerFor(businessId);
  return {seller:seller??null,
    buyers:managerQualifications(businessId,f.managerId,offset,Date.now(),seller?.offerId).map(b=>{
      const permission=permissionFor(businessId,b.buyerId)??null;
      const restriction=buyingRequestRestriction({businessId,...b.evidence,recipient:permission?.recipient});
      const stale=permission && stalePermission(permission,b.evidence.source);
      return {buyerId:b.buyerId,identity:b.evidence.identity,state:b.qualification.state,
        permission:stale ? {...permission,enabled:0} : permission,
        contact:restriction?.contact??b.qualification.contact,restriction};
    }),
    copies:readSales(db=>table(db,"business_copies") && table(db,"business_inboxes")?
      db.prepare<[],{id:string;brand:string;template:string;account:string}>(`
        SELECT c.id,c.brand,c.template,i.account FROM business_copies c JOIN business_inboxes i ON i.copyId=c.id`).all():[])??[],
    effects:communicationEffects().filter(e=>e.spec.businessId===businessId && e.spec.slot.startsWith("intro:"))};
}
