import type {PlanRef, PlanCheck} from "./business-plans.js";
import {publicSource} from "../sales-store.js";
import {createHash} from "node:crypto";
import {allServices} from "./service-catalog.js";
import {demandCategory} from "./demand-categories.js";
import {demandNotices,type DemandNotice} from "./shared-discovery.js";
import {globalBindings} from "./global-source.js";
import {approvedServiceIds} from "./service-mandate.js";

const services=new Map(allServices.map(s=>[s.id,s]));
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
const names=(name:string)=>name.normalize("NFKD").toLowerCase().replace(/\p{M}/gu,"").replace(/[^\p{L}\p{N}]/gu,"");
const minimumBuyers=2;
type Example=Pick<DemandNotice,"id"|"url"|"published"|"deadline"|"country"|"feed">;
type Group={key:string;name:string;deliverable:string;serviceId:string|null;market:string;
  buyers:Map<string,Example>;notices:number};
export type DemandPlan=ReturnType<typeof buildDemandPlans>[number];

// Use connected components for counting only. A shared spelling can
// conservatively reduce the count, never merge legal records or grant access.
type BuyerIdentity = Pick<DemandNotice,"buyerId"|"buyer">;
export function provisionalBuyerKeys(rows:readonly BuyerIdentity[]){
  const parents=new Map<string,string>();
  function root(key:string){
    let value=key;
    while(parents.has(value))value=parents.get(value)!;
    if(key!==value)parents.set(key,value);
    return value;
  }
  for(const r of rows){
    const name=names(r.buyer);
    if(!name||!r.buyerId||/^(?:unknown|anonymous|na|none|notavailable|undisclosed)$/.test(name))continue;
    const a=root("id:"+r.buyerId),b=root("name:"+name);
    if(a!==b)parents.set(a<b?b:a,a<b?a:b);
  }
  return (r:BuyerIdentity)=>root("id:"+r.buyerId);
}

// A title can support one hypothesis. Keep local delivery needs separated by
// market. Existing digital services use a single worldwide trial per offer.
export function buildDemandPlans(rows:readonly DemandNotice[],approved:readonly string[],threshold:1|2=minimumBuyers){
  const groups=new Map<string,Group>(),buyerKey=provisionalBuyerKeys(rows);
  for(const r of rows){
    const service=r.offer?services.get(r.offer):undefined;
    const category=service?undefined:demandCategory(r.title);
    if(!service&&(!category||r.country==="ZZ"))continue;
    const market=service||category?.remote?"Worldwide":r.country;
    const key=service?"service:"+service.id:"research:"+category!.id+":"+market;
    const g:Group=groups.get(key)??{key,name:service?.name??category!.name,deliverable:service?.scope??category!.deliverable,
      serviceId:service?.id??null,market,buyers:new Map(),notices:0};
    const label=names(r.buyer);
    if(!label||!r.buyerId||/^(?:unknown|anonymous|na|none|notavailable|undisclosed)$/.test(label))continue;
    g.notices++;
    const component=buyerKey(r);
    if(!g.buyers.has(component)){
      const {id,url,published,deadline,country,feed}=r;
      g.buyers.set(component,{id,url,published,deadline,country,feed});
    }
    groups.set(key,g);
  }
  return [...groups.values()].filter(g=>g.buyers.size>=threshold).map(g=>{
    const evidence=[...g.buyers.values()];
    const state=!g.serviceId?"capability-needed":approved.includes(g.serviceId)?"trial-candidate":"approval-needed";
    return {key:g.key,name:g.name,market:g.market,deliverable:g.deliverable,serviceId:g.serviceId,state,
      candidateBuyers:g.buyers.size,notices:g.notices,countries:[...new Set(evidence.map(e=>e.country))].sort(),
      sourceDigest:digest(JSON.stringify(evidence)),examples:evidence.slice(-5).reverse(),
      validation:"Verify scope, local eligibility, fulfilment cost and an authorised route before making any offer.",
      stop:"Withdraw the proposal when fewer than two independent buyer signals remain."};
  }).sort((a,b)=>b.candidateBuyers-a.candidateBuyers||a.key.localeCompare(b.key));
}

// Business-specific grants cannot be repurposed as fleet-wide permission.
// The automatic global policy is the only default for unassigned ventures.
export function portfolioDemand(now:number,approved=approvedServiceIds()){
  if(globalBindings()!=="automatic")return {available:false,plans:[] as DemandPlan[]};
  try{
    const rows=demandNotices(now);
    return {available:true,plans:buildDemandPlans(rows,approved)};
  }catch{return {available:false,readFailed:true,plans:[] as DemandPlan[]};}
}
export function demandPage(offset:number,now=Date.now()){
  if(!Number.isSafeInteger(offset)||offset<0)throw Error("Invalid demand page.");
  const {available,plans}=portfolioDemand(now);
  return {available,observedAt:now,minimumBuyers,total:plans.length,items:plans.slice(offset,offset+50),
    nextOffset:offset+50<plans.length?offset+50:null};
}

// Private drafts are distinct from funded ventures. Retain the first-seen
// date for stable needs, and discard source details when a plan goes stale.
export function saveDemandDrafts(db:import("better-sqlite3").Database,plans:DemandPlan[],now:number){
  db.exec(`CREATE TABLE IF NOT EXISTS demand_business_drafts(
    key TEXT PRIMARY KEY,created INTEGER NOT NULL,changed INTEGER NOT NULL,plan TEXT NOT NULL)`);
  db.prepare("DELETE FROM demand_business_drafts WHERE key NOT IN (SELECT value FROM json_each(?))")
    .run(JSON.stringify(plans.map(p=>p.key)));
  const save=db.prepare(`INSERT INTO demand_business_drafts VALUES(?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET plan=excluded.plan,changed=excluded.changed
    WHERE plan<>excluded.plan`);
  for(const plan of plans)save.run(plan.key,now,now,JSON.stringify(plan));
}

// Input belongs to a trusted source reader. A plan or model can select source
// references, never supply the attribution, permission or price behind them.
export type DemandObservation = BuyerIdentity & {
  observationId:string; originalId:string; requestId:string|null; findingId:string|null;
  evidenceRevision:number; observedAt:number; validUntil:number|null; source:string;
  refreshedAt?:number; trialStartedAt?:number; deadline?:number; firstPartyHost?:string;
  kind:"request"|"need"|"summary"; versionDigest:string; priceMinor:number|null;
  currency:"AUD"|"USD"; responseRoute:string|null; channel:"inbound"|"buyer-requests";
};
export type DemandRoute = "direct"|"repeated"|"public-trial";
type OfferTerms = PlanRef & Pick<DemandObservation,"versionDigest"|"currency"|"priceMinor">;

// This reader belongs to the acquisition authority domain. A catalogue,
// channel label or a grant for another Business cannot stand in for it.
export type ReadAcquisition = (ref:PlanRef, now:number) => (PlanRef & PlanCheck & {
  versionDigest:string; grantRevision:number; channel:DemandObservation["channel"];
}) | null;

const day = 86_400_000;
function expires(o:DemandObservation, now:number) {
  const dated = (value:number) => Number.isSafeInteger(value) && value > 0 && value <= now;
  if (!dated(o.observedAt) || o.refreshedAt !== undefined && !dated(o.refreshedAt) ||
      o.trialStartedAt !== undefined && !dated(o.trialStartedAt)) return 0;
  return Math.min(o.observedAt + 30 * day, o.validUntil ?? Infinity, o.deadline ?? Infinity,
    o.refreshedAt === undefined ? Infinity : o.refreshedAt + day,
    o.trialStartedAt === undefined ? Infinity : o.trialStartedAt + 14 * day);
}

export function reviewPlanDemand(terms:OfferTerms, route:DemandRoute, observations:DemandObservation[], now:number, readAcquisition?:ReadAcquisition) {
  let routeExpiry = Infinity;
  const reasons:string[] = [];
  const seen = new Set<string>();
  const sources = [...observations].sort((a,b) => a.observedAt-b.observedAt).filter(o => {
    if (o.originalId !== o.observationId || o.kind === "summary") return false;
    const identity = o.requestId ? "request:"+o.requestId : "observation:"+o.observationId;
    if (seen.has(identity)) return false;
    seen.add(identity);
    if (route === "public-trial" && o.refreshedAt === undefined) return false;
    try { publicSource(o.source); } catch { return false; }
    return (o.kind === "request" || o.kind === "need") &&
      o.versionDigest === terms.versionDigest && o.buyerId.trim() && names(o.buyer) &&
      !/^(?:unknown|anonymous|na|none|notavailable|undisclosed)$/.test(names(o.buyer)) && expires(o, now) > now;
  });
  // First-party staff pages may use different contact names. A common host
  // can lower the count, never establish independence on a shared feed.
  const aliases = sources.flatMap(o => o.firstPartyHost ?
    [{buyerId:o.buyerId,buyer:"host "+o.firstPartyHost}] : []);
  const key = provisionalBuyerKeys([...sources,...aliases]);
  const buyerCount = new Set(sources.map(key)).size;
  const requests = sources.filter(o => o.kind === "request" && o.requestId?.trim());
  const requestBuyerCount = new Set(requests.map(key)).size;
  const priced = (o:DemandObservation) => o.currency === terms.currency && Number.isSafeInteger(terms.priceMinor) &&
    terms.priceMinor !== null && terms.priceMinor > 0 && Number.isSafeInteger(o.priceMinor) &&
    o.priceMinor !== null && o.priceMinor >= terms.priceMinor;
  if (route === "direct") {
    if (requests.length !== 1 || sources.length !== 1 || !priced(requests[0]) || !requests[0].responseRoute?.trim())
      reasons.push("Verify one exact request, budget and permitted response route together.");
  } else {
    if (route === "public-trial") {
      const findings = new Set(observations.map(o => o.findingId));
      if (!findings.size || [...findings].some(id => !id ||
        new Set(requests.filter(o => o.findingId === id).map(key)).size < minimumBuyers))
        reasons.push("Verify current requests from two independent buyers for each finding.");
    }
    if (buyerCount < 3) reasons.push("Find three independent organisations with this need.");
    if (!requestBuyerCount) reasons.push("Verify an explicit request for this offer.");
    if (!sources.some(priced)) reasons.push("Verify a budget at or above the proposed price.");
    const grant = readAcquisition?.(terms,now);
    if (!grant || grant.state !== "pass" || grant.checkedAt !== now || !grant.evidenceRef?.trim() ||
        !Number.isSafeInteger(grant.grantRevision) || grant.grantRevision < 1 ||
        grant.workspaceId !== terms.workspaceId || grant.planId !== terms.planId ||
        grant.revision !== terms.revision || grant.versionDigest !== terms.versionDigest ||
        !grant.validUntil || grant.validUntil <= now || !requests.some(o => o.channel === grant.channel))
      reasons.push("Check the authorised acquisition channel for this plan revision.");
    else routeExpiry = grant.validUntil;
  }
  return { state:reasons.length ? "hold" as const : "pass" as const, reasons, route, checkedAt:now,
    requestId:route === "direct" && !reasons.length ? requests[0].requestId : null,
    validUntil:sources.length ? Math.min(routeExpiry,...sources.map(o => expires(o, now))) : null,
    sources:sources.map(o => ({ observationId:o.observationId, findingId:o.findingId, requestId:o.requestId,
      sourceHost:new URL(o.source).hostname, priceMinor:o.priceMinor, currency:o.currency,
      evidenceRevision:o.evidenceRevision, observedAt:o.observedAt, validUntil:expires(o, now) })),
    buyerCount, requestBuyerCount, commitmentAuthorized:false as const };
}
