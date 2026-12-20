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
export function provisionalBuyerKeys(rows:readonly DemandNotice[]){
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
  return (r:DemandNotice)=>root("id:"+r.buyerId);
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
