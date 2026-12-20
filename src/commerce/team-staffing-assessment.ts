import {createHash} from "node:crypto";
import {existsSync} from "node:fs";
import {join} from "node:path";
import type Database from "better-sqlite3";
import {fleetDirectory} from "../fleet-paths.js";
import {businessStackCatalogue} from "../skills/business-stack.js";
import {baselineRoster} from "./baseline-roster.js";
import {operationStore} from "./commercial-mandate.js";
import {teamRoster,withCommercialJobs} from "./team-dispatch.js";
import {growthWorkerActive} from "./growth-service.js";
import {agentDirectory,canRunUnattended,loadAgent} from "../local-config.js";
import {fleetPaused} from "../state/fleet-state.js";
import {readSales} from "../sales-store.js";
import {approvedServiceIds} from "./service-mandate.js";
import {allServices} from "./service-catalog.js";

const roles = {
  "audience-plan":"marketing", "content-assets":"content-creator", "site-search":"seo",
  "paid-acquisition":"advertising", "referral-channel":"partnership-finder",
  "supplier-sourcing":"supplier-finder", "stock-tracking":"inventory-manager",
  "purchase":"procurement", "technical-defect":"developer", "visual-design":"designer",
  "human-vacancy":"recruitment",
} as const;
export type StaffingNeedKind=keyof typeof roles;
type Role=typeof roles[StaffingNeedKind];
type Source={reference:string;revision:string;observedAt:number};
type Channel=Source & {kind:"site"|"paid"|"referral"|"other";authorized:boolean|null;measurable:boolean|null};
type Need=Source & {kind:StaffingNeedKind;reason:string;result:string;dueAt:number|null;
  approved?:boolean;eligible?:boolean;requiredAccess?:string[];blocker?:string;
  independentUnits?:number;availableUnits?:number;cost?:{amountCents:number;currency:"AUD"|"USD";basis:string}};
export type BusinessOperatingEvidence={
  offer:{revision:string;description:string;fulfilment:"stock"|"digital"|"service"|"withdrawn"};
  channels:Channel[];commitments:{reference:string;revision:string;dueAt:number|null;result:string}[];
  access:{name:string;available:boolean|null;revision:string}[];needs:Need[];
};
type Snapshot={revision:number;at:number;body:string;sourceRevision:string};
type Venture={id:string;managerId:string;key:string;brief:string;generation:number;state:string};
type Decision="hire"|"reuse"|"capacity"|"blocked"|"none";
type Assessment={businessId:string;managerId:string;revision:string;assessedAt:number;decision:Decision;
  role:Role|null;reason:string;outcome:string|null;urgency:number|null;capabilityGap:string|null;
  evidence:Source[];sourceRevisions:Record<string,string>;estimatedCost:Need["cost"]|null;
  missingPermissions:string[];nextReview:string;grantsAuthority:false;surplusUnits?:number;nextReviewAt?:number|null};

const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const has=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const exists=()=>existsSync(join(fleetDirectory(),"commercial-operation.db"));
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS business_operating_evidence(
    business TEXT NOT NULL,manager TEXT NOT NULL,revision INTEGER NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL,sourceRevision TEXT NOT NULL,
    PRIMARY KEY(business,revision));
    CREATE TABLE IF NOT EXISTS business_staffing_assessments(
    seq INTEGER PRIMARY KEY,business TEXT NOT NULL,manager TEXT NOT NULL,revision TEXT NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS staffing_assessment_scope ON business_staffing_assessments(business,seq);`);
}
function scope(db:Database.Database,business:string,manager:string):Venture{
  const row=has(db,"ventures") && db.prepare<[string,string],Venture>(
    "SELECT id,managerId,key,brief,generation,state FROM ventures WHERE id=? AND managerId=? AND state!='retired'").get(business,manager);
  if(!row)throw Error("Manager scope denied.");
  return row;
}
function latest(db:Database.Database,business:string,manager:string){
  if(!has(db,"business_operating_evidence"))return;
  return db.prepare<[string,string],Snapshot>(`SELECT revision,at,body,sourceRevision FROM business_operating_evidence
    WHERE business=? AND manager=? ORDER BY revision DESC LIMIT 1`).get(business,manager);
}
const text=(v:unknown)=>typeof v==="string" && v.trim().length>0 && v.length<=500;
const time=(v:unknown)=>typeof v==="number" && Number.isSafeInteger(v) && v>0;
function validate(e:BusinessOperatingEvidence,now:number){
  if(!time(now)||!e||!e.offer||!text(e.offer.revision)||!text(e.offer.description)||
    !["stock","digital","service","withdrawn"].includes(e.offer.fulfilment)||
    !Array.isArray(e.channels)||!Array.isArray(e.commitments)||!Array.isArray(e.access)||!Array.isArray(e.needs)||
    e.channels.length>100||e.commitments.length>500||e.access.length>100||e.needs.length>100)
    throw Error("Invalid operating evidence.");
  const source=(s:Source)=>s && text(s.reference)&&text(s.revision)&&time(s.observedAt)&&s.observedAt<=now;
  if(e.channels.some(c=>!source(c)||!["site","paid","referral","other"].includes(c.kind)||
       ![true,false,null].includes(c.authorized)||![true,false,null].includes(c.measurable)) ||
    e.commitments.some(c=>!text(c.reference)||!text(c.revision)||!text(c.result)||!(c.dueAt===null||time(c.dueAt))) ||
    new Set(e.access.map(a=>a.name)).size!==e.access.length ||
    new Set(e.needs.map(n=>n.reference)).size!==e.needs.length ||
    e.access.some(a=>!text(a.name)||!text(a.revision)||![true,false,null].includes(a.available)) ||
    e.needs.some(n=>!source(n)||!Object.hasOwn(roles,n.kind)||!text(n.reason)||!text(n.result)||
      !(n.dueAt===null||time(n.dueAt))||
      n.requiredAccess!==undefined && (!Array.isArray(n.requiredAccess)||n.requiredAccess.some(a=>!text(a)))||
      n.blocker!==undefined && !text(n.blocker)||
      n.independentUnits!==undefined && (!Number.isSafeInteger(n.independentUnits)||n.independentUnits<0)||
      n.availableUnits!==undefined && (!Number.isSafeInteger(n.availableUnits)||n.availableUnits<0)||
      n.cost!==undefined && (!Number.isSafeInteger(n.cost.amountCents)||n.cost.amountCents<0||
        !["AUD","USD"].includes(n.cost.currency)||!text(n.cost.basis))))
    throw Error("Invalid operating evidence.");
}

// Observation timestamps and collection order do not change the work itself.
function material(e:BusinessOperatingEvidence){
  const sort=<T>(values:T[])=>values.map(v=>JSON.stringify(v)).sort();
  const withoutTime=<T extends Source>(v:T)=>{const {observedAt,...rest}=v;return rest;};
  return hash([e.offer,sort(e.channels.map(withoutTime)),sort(e.commitments),
    sort(e.access),sort(e.needs.map(withoutTime))]);
}

// Record observed operating facts only. These records cannot authorize a hire or external access.
export function recordBusinessOperatingEvidence(business:string,manager:string,revision:number,e:BusinessOperatingEvidence,now=Date.now()){
  validate(e,now);
  return operationStore(true,db=>db.transaction(()=>{
    schema(db);const b=scope(db,business,manager);
    const old=latest(db,business,manager);
    if((old?.revision??0)!==revision || old && old.at>now)throw Error("Operating evidence changed.");
    const body=JSON.stringify(e);
    const sourceRevision=operatingSource(db,b);
    if(old && old.sourceRevision===sourceRevision &&
      material(JSON.parse(old.body) as BusinessOperatingEvidence)===material(e))return old.revision;
    const next=(db.prepare("SELECT MAX(revision) FROM business_operating_evidence WHERE business=?")
      .pluck().get(business) as number|null??0)+1;
    db.prepare("INSERT INTO business_operating_evidence VALUES(?,?,?,?,?,?)").run(business,manager,next,now,body,sourceRevision);
    return next;
  }).immediate());
}

// The digital offer and channel come from the actual linked trial. Free text is
// retained as evidence only and never parsed into a capability or permission.
function trialFacts(db:Database.Database,b:Venture){
  if(!has(db,"discovery_trial_bindings"))return null;
  const binding=db.prepare<[string],{trialId:number;serviceId:string;revision:number;approvedAt:number}>(
    "SELECT trialId,serviceId,revision,approvedAt FROM discovery_trial_bindings WHERE businessId=? AND enabled=1").get(b.id);
  if(!binding || !approvedServiceIds().includes(binding.serviceId))return null;
  const service=allServices.find(s=>s.id===binding.serviceId);
  if(!service)return null;
  return readSales(s=>{
    if(!has(s,"demand_experiments"))return null;
    const row=s.prepare<[number],{hypothesis:string;channel:string;closedAt:number|null;serviceId:string|null}>(
      "SELECT hypothesis,channel,closedAt,serviceId FROM demand_experiments WHERE id=?").get(binding.trialId);
    if(!row || row.closedAt!==null || row.serviceId!==binding.serviceId)return null;
    const orders=has(s,"service_orders")?s.prepare<[number,string],{reference:string;issuedAt:number;review:number}>(
      "SELECT reference,issuedAt,review FROM service_orders WHERE experimentId=? AND serviceId=? ORDER BY reference")
      .all(binding.trialId,binding.serviceId):[];
    return {offer:{revision:hash([binding,row.hypothesis,service.scope]),description:service.name+" · "+service.scope,
      fulfilment:"digital" as const},channel:row.channel,revision:String(binding.revision),
      observedAt:binding.approvedAt,commitments:orders.map(o=>({reference:o.reference,revision:hash(o),dueAt:null,
        result:o.review?"Review order before release":"Check order fulfilment"}))};
  })??null;
}

function operatingSource(db:Database.Database,b:Venture){
  return hash([b.key,b.brief,b.generation,b.state,trialFacts(db,b)]);
}

function inputs(db:Database.Database,b:Venture){
  const snapshot=latest(db,b.id,b.managerId);
  const trial=trialFacts(db,b);
  const mandate=db.prepare<[],{revision:number;enabled:number}>("SELECT revision,enabled FROM operation WHERE id=1").get();
  const recorded=snapshot && snapshot.sourceRevision===operatingSource(db,b)?JSON.parse(snapshot.body) as BusinessOperatingEvidence:null;
  const facts:BusinessOperatingEvidence|null=recorded ?? (trial?{
    offer:trial.offer,commitments:trial.commitments,needs:[],access:[],
    channels:[{kind:trial.channel==="partners"?"referral":"other",authorized:null,measurable:null,
      reference:"trial:"+trial.revision,revision:trial.offer.revision,observedAt:trial.observedAt}]
  }:null);
  const roster:{role:string;agent:string;status:string}[]=facts?.needs.length?baselineRoster(b.id).map(r=>({
    role:r.role,agent:r.linkedAgentId??r.agentId,status:r.status
  })):[];
  if(facts?.needs.length && has(db,"business_stack_bindings")){
    const members=teamRoster().find(t=>t.businessId===b.key && t.managerId===b.managerId);
    const bindings=db.prepare<[string],{role:string;agent:string;revision:string;digest:string}>(
      "SELECT role,agent,revision,digest FROM business_stack_bindings WHERE business=?").all(b.id);
    const catalog=businessStackCatalogue().roles;
    for(const row of bindings){
      const item=catalog.find(r=>r.role===row.role && r.revision===row.revision && r.digest===row.digest);
      const review=has(db,"business_stack_reviews") ? db.prepare<[string,string],{status:string;digest:string}>(
        "SELECT status,digest FROM business_stack_reviews WHERE role=? AND revision=?").get(row.role,row.revision) : undefined;
      if(members?.agentIds.includes(row.agent) && item?.status==="approved" && !item.retired &&
        review?.status==="approved" && review.digest===row.digest)
      {
        let status="active";
        try{
          const config=loadAgent(agentDirectory(row.agent));
          if(fleetPaused() || !growthWorkerActive(row.agent) || !canRunUnattended(config))status="unavailable";
          else withCommercialJobs(row.agent,()=>true,true);
        }catch{status="unavailable";}
        roster.push({role:row.role,agent:row.agent,status});
      }
    }
  }
  roster.sort((a,c)=>a.role.localeCompare(c.role)||a.agent.localeCompare(c.agent));
  const revisions={business:operatingSource(db,b),operating:snapshot ? String(snapshot.revision)+(recorded?"":":stale") : "unknown",
    trial:trial?hash(trial):"unknown",roster:hash(roster),mandate:String(mandate?.revision??"unknown")};
  return {facts,roster,revisions,mandate};
}

function eligible(n:Need,f:BusinessOperatingEvidence){
  const channel=(kind:Channel["kind"],measurable=false)=>f.channels.some(c=>c.kind===kind&&c.authorized===true&&(!measurable||c.measurable===true));
  switch(n.kind){
    case "site-search":return channel("site");
    case "paid-acquisition":return channel("paid",true) && n.approved===true;
    case "referral-channel":return channel("referral") && n.eligible===true;
    case "stock-tracking":return f.offer.fulfilment==="stock";
    case "purchase":return n.approved===true;
    case "human-vacancy":return n.approved===true;
    default:return true;
  }
}

function evaluate(b:Venture,input:ReturnType<typeof inputs>,now:number):Assessment[]{
  const {facts:f,roster,revisions,mandate}=input;
  const base={businessId:b.id,managerId:b.managerId,sourceRevisions:revisions,grantsAuthority:false as const};
  const none:Omit<Assessment,"revision"|"assessedAt">={...base,decision:"none",role:null,
    reason:f?.offer.fulfilment==="withdrawn"?"Offer withdrawn.":f?"No confirmed missing expertise.":"Current operating evidence is unavailable.",
    outcome:null,urgency:null,capabilityGap:null,evidence:[],estimatedCost:null,missingPermissions:[],
    nextReview:"Review when the offer, channels, commitments, access or roster changes."};
  const results:Omit<Assessment,"revision"|"assessedAt">[]=[];
  if(f && f.offer.fulfilment!=="withdrawn"){
    const needs=[...f.needs].filter(n=>n.observedAt<=now && eligible(n,f))
      .sort((a,c)=>(a.dueAt??Infinity)-(c.dueAt??Infinity)||a.kind.localeCompare(c.kind)||a.reference.localeCompare(c.reference));
    for(const n of needs){
      const role=roles[n.kind];
      const existing=roster.find(r=>r.role===role && ["active","waiting"].includes(r.status));
      const unavailable=roster.some(r=>r.role===role && !["active","waiting"].includes(r.status));
      const missing=(n.requiredAccess??[]).filter(name=>!f.access.some(a=>a.name===name&&a.available===true));
      const blocked=n.blocker || missing.length>0 || (!existing && unavailable) || mandate?.enabled===0;
      const capacity=existing && n.independentUnits!==undefined && n.availableUnits!==undefined &&
        n.independentUnits>n.availableUnits;
      const surplus=existing && n.independentUnits!==undefined && n.availableUnits!==undefined
        ? Math.max(0,n.availableUnits-n.independentUnits):0;
      const decision:Decision=blocked?"blocked":capacity?"capacity":existing?"reuse":"hire";
      results.push({...base,decision,role,reason:blocked?(n.blocker??(missing.length?"Required access is unconfirmed.":"Assignment or mandate is unavailable.")):
        capacity?"Existing role has excess independent work.":surplus?"Existing Agent can absorb the work; surplus capacity remains for review.":
        existing?"An eligible Agent already covers the capability.":n.reason,
        outcome:n.result,urgency:n.dueAt,nextReviewAt:n.dueAt,capabilityGap:n.kind,evidence:[{reference:n.reference,revision:n.revision,observedAt:n.observedAt}],
        estimatedCost:n.cost??null,missingPermissions:missing,...(surplus?{surplusUnits:surplus}:{}),
        nextReview:decision==="blocked"?"Review when the blocker, access or mandate changes.":decision==="capacity"?
          "Review independent workload and compatible capacity.":"Review when the result, deadline, offer or roster changes."});
    }
  }
  return (results.length?results:[none]).map(result=>({...result,revision:hash(result),assessedAt:now}));
}

type Lifecycle={previous:Assessment[];current:Assessment[];at:number;previousEvidence?:BusinessOperatingEvidence|null;currentEvidence?:BusinessOperatingEvidence|null;
  actions:{reference:string|null;decision:Decision;reason:string;nextReview:string;incrementalCommitmentNanos:number;action:string}[]};
type SavedCycle=Lifecycle & {signature:string;commitments?:Record<string,number>};
function decodeCycle(body:string):SavedCycle{
  const parsed=JSON.parse(body) as SavedCycle|Assessment;
  if("current" in parsed)return parsed;
  return {previous:[],current:[parsed],at:parsed.assessedAt,actions:[],signature:hash([parsed.revision])};
}
function signature(results:Assessment[]){return hash(results.map(r=>r.revision));}
function latestCycle(db:Database.Database,business:string,manager:string){
  if(!has(db,"business_staffing_assessments"))return;
  const row=db.prepare<[string,string],{body:string}>(
    "SELECT body FROM business_staffing_assessments WHERE business=? AND manager=? ORDER BY seq DESC LIMIT 1").get(business,manager);
  return row?decodeCycle(row.body):undefined;
}
function commitments(db:Database.Database,business:string):Map<string,number>{
  const amounts=new Map<string,number>();
  if(!has(db,"managed_agents")||!has(db,"managed_allocations"))return amounts;
  const rows=db.prepare<[],{body:string;ceiling:number}>(
    "SELECT m.body,a.ceiling FROM managed_agents m JOIN managed_allocations a ON a.agent=m.id").all();
  for(const row of rows){
    const intent=JSON.parse(row.body) as {businessId:string;role:string};
    if(intent.businessId===business)amounts.set(intent.role,(amounts.get(intent.role)??0)+row.ceiling);
  }
  return amounts;
}

function assessNeeds(db:Database.Database,business:string,manager:string,now:number):Assessment[]{
    const b=scope(db,business,manager);
    const input=inputs(db,b);
    const current=evaluate(b,input,now);
    const old=latestCycle(db,business,manager);
    const sig=signature(current);
    const amounts=commitments(db,business);
    const committed=Object.fromEntries(amounts);
    if(old?.signature===sig && hash(old.commitments??{})===hash(committed))return old.current;
    if(old?.signature===sig)current.splice(0,current.length,...old.current);
    const reported=new Set<string>();
    const actions:Lifecycle["actions"]=current.map(a=>{
      const amount=a.role?amounts.get(a.role)??0:0;
      const increment=old && a.role && !reported.has(a.role)?Math.max(0,amount-(old.commitments?.[a.role]??0)):0;
      if(a.role)reported.add(a.role);
      return {reference:a.evidence[0]?.reference??null,decision:a.decision,reason:a.reason,
        nextReview:a.nextReview,incrementalCommitmentNanos:increment,
        action:increment?"Managed funding committed":a.decision==="reuse"?"Reassign to existing Agent":
          a.decision==="hire"?"Recommend specialist":a.decision==="capacity"?"Review capacity":
          a.decision==="blocked"?"Hold recommendation":"No action"};
    });
    const cycle:SavedCycle={previous:old?.current??[],current,at:now,actions,signature:sig,
      commitments:committed,previousEvidence:old?.currentEvidence??null,currentEvidence:input.facts};
    // Existing allocations remain visible when a recommendation is withdrawn.
    for(const a of cycle.previous){
      if(a.role && !current.some(c=>c.role===a.role) && amounts.has(a.role)){
        cycle.actions.push({reference:a.evidence[0]?.reference??null,decision:"none",
          reason:"Previous recommendation superseded. Existing commitments remain for review.",
          nextReview:"Review unsettled commitments before releasing funds.",
          incrementalCommitmentNanos:0,action:"Preserve existing commitment for review"});
      }
    }
    db.prepare("INSERT INTO business_staffing_assessments(business,manager,revision,body) VALUES(?,?,?,?)")
      .run(business,manager,sig,JSON.stringify(cycle));
    return current;
}

export function assessBusinessStaffingNeeds(business:string,manager:string,now=Date.now()):Assessment[]{
  if(!time(now))throw Error("Invalid assessment time.");
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>assessNeeds(db,business,manager,now)).immediate();
  });
}

export function assessBusinessStaffing(business:string,manager:string,now=Date.now()):Assessment{
  return assessBusinessStaffingNeeds(business,manager,now)[0];
}

export function readBusinessStaffingAssessment(business:string,manager:string,now=Date.now()):Assessment|undefined{
  return readCurrent(business,manager,now)?.[0];
}

function readCurrent(business:string,manager:string,now:number):Assessment[]|undefined{
  if(!time(now)||!exists())return;
  return operationStore(false,db=>{
    const b=scope(db,business,manager);
    const cycle=latestCycle(db,business,manager);
    if(!cycle)return;
    const current=evaluate(b,inputs(db,b),now);
    return signature(current)===cycle.signature?cycle.current:undefined;
  });
}

export function readBusinessStaffingNeed(business:string,manager:string,reference:string,now=Date.now()){
  return readCurrent(business,manager,now)?.find(a=>a.evidence[0]?.reference===reference);
}

export function latestStaffingLifecycle(business:string,manager:string):Lifecycle|undefined{
  if(!exists())return;
  return operationStore(false,db=>{
    scope(db,business,manager);
    const cycle=latestCycle(db,business,manager);
    if(!cycle)return;
    const {previous,current,at,actions,previousEvidence,currentEvidence}=cycle;
    return {previous,current,at,actions,previousEvidence,currentEvidence};
  });
}

// Read the same scoped lifecycle projections in one connection for a fleet review.
export function latestStaffingLifecycles(scopes:{businessId:string;managerId:string}[]):(Lifecycle|undefined)[]{
  if(!scopes.length)return [];
  if(!exists())return scopes.map(()=>undefined);
  return operationStore(false,db=>{
    if(!has(db,"business_staffing_assessments")){
      for(const item of scopes)scope(db,item.businessId,item.managerId);
      return scopes.map(()=>undefined);
    }
    const rows=db.prepare<[string],{position:number;body:string|null}>(`
      SELECT CAST(s.key AS INTEGER) position,a.body FROM json_each(?) s
      JOIN ventures v ON v.id=json_extract(s.value,'$.businessId')
        AND v.managerId=json_extract(s.value,'$.managerId') AND v.state!='retired'
      LEFT JOIN business_staffing_assessments a ON a.seq=(
        SELECT max(x.seq) FROM business_staffing_assessments x
        WHERE x.business=v.id AND x.manager=v.managerId)
      ORDER BY position`).all(JSON.stringify(scopes));
    if(rows.length!==scopes.length)throw Error("Manager scope denied.");
    return rows.map(({body})=>{
      if(!body)return undefined;
      const {previous,current,at,actions,previousEvidence,currentEvidence}=decodeCycle(body);
      return {previous,current,at,actions,previousEvidence,currentEvidence};
    });
  });
}

export function staffingLifecycle(business:string,manager:string):Lifecycle[]{
  if(!exists())return [];
  return operationStore(false,db=>{
    scope(db,business,manager);
    if(!has(db,"business_staffing_assessments"))return [];
    return db.prepare<[string,string],{body:string}>(
      "SELECT body FROM business_staffing_assessments WHERE business=? AND manager=? ORDER BY seq")
      .all(business,manager).map(row=>{
        const {previous,current,at,actions,previousEvidence,currentEvidence}=decodeCycle(row.body);
        return {previous,current,at,actions,previousEvidence,currentEvidence};
      });
  });
}

export function reconcileBusinessStaffing(now=Date.now()){
  if(!exists())return [];
  if(!time(now))throw Error("Invalid assessment time.");
  return operationStore(true,db=>{
    if(!has(db,"ventures"))return [];
    schema(db);
    const businesses=db.prepare<[],{id:string;managerId:string}>(
      "SELECT id,managerId FROM ventures WHERE state!='retired' ORDER BY id").all();
    return db.transaction(()=>businesses.flatMap(b=>assessNeeds(db,b.id,b.managerId,now))).immediate();
  });
}

export function currentBusinessOperatingEvidence(business:string,manager:string){
  if(!exists())return;
  return operationStore(false,db=>{
    const b=scope(db,business,manager);
    const record=latest(db,business,manager);
    if(!record || record.sourceRevision!==operatingSource(db,b))return;
    return {revision:record.revision,evidence:JSON.parse(record.body) as BusinessOperatingEvidence};
  });
}
