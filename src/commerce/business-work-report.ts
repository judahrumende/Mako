import {businessWorkClaims,businessWorkHistory,type BusinessWork} from "./work-claims.js";
import {businessWorkMember,businessWorkScope,teamRoster,withCommercialJobs} from "./team-dispatch.js";
import {operationStore} from "./commercial-store.js";
import {jobAttempts} from "../state/provider-usage.js";
import {createHash} from "node:crypto";
import {recordCapabilityFailure} from "./agent-capabilities.js";

export function recordBusinessWorkQualityFailure(managerId:string,work:BusinessWork,evidence:string,now:number,
  severity:"critical"|"noncritical"="noncritical"){
  if(!Number.isSafeInteger(now)||now<0||!evidence.trim()||evidence.length>256||
    !businessWorkMember(work.businessId,managerId,true))throw Error("Current Manager and quality evidence required.");
  const recorded=operationStore(true,db=>db.transaction(()=>{
    const current=businessWorkClaims(work.businessId).find(w=>w.key===work.key);
    if(!current || current.generation!==work.generation || !current.claimant ||
      !["completed","blocked"].includes(current.state))throw Error("Current reviewed work required.");
    const prior=db.prepare("SELECT 1 FROM business_work_events WHERE workKey=? AND generation=? AND event='qualityFailed' AND evidence=?")
      .get(work.key,work.generation,evidence);
    if(!prior){
      db.prepare("INSERT INTO business_work_events(workKey,generation,at,event,evidence) VALUES(?,?,?,'qualityFailed',?)")
        .run(work.key,work.generation,now,evidence);
    }
    db.prepare("UPDATE business_work SET state='blocked',expiresAt=NULL,progress='Manager quality review required' WHERE key=? AND generation=? AND state='completed'")
      .run(work.key,work.generation);
    return prior ? undefined : current;
  }).immediate());
  if(recorded?.claimant && recorded.jobId) {
    try {
      withCommercialJobs(recorded.claimant,(_jobs,db)=>recordCapabilityFailure(db,recorded.jobId!,severity,
        createHash("sha256").update(JSON.stringify({workKey:recorded.key,generation:recorded.generation,evidence})).digest("hex"),now),true);
    } catch { /* Preserve the recorded quality finding if the Agent evidence store is unavailable. */ }
  }
}

export function readBusinessWorkReport(managerId:string,businessId:string,now:number){
  if(!Number.isSafeInteger(now)||now<0)throw Error("Invalid report time.");
  const scope=businessWorkScope(businessId);
  const team=teamRoster().find(t=>t.businessId===scope.key);
  if(!team || team.managerId!==managerId || scope.managerId && scope.managerId!==managerId)
    throw Error("Current Business Manager required.");
  const work=businessWorkClaims(scope.id),history=businessWorkHistory(scope.id).filter(e=>e.at<=now);
  const byKey=new Map(work.map(w=>[w.key,w]));
  const assignments=history.filter(e=>e.event==="assigned");
  const agents=new Map<string,{completed:number;unresolved:number;withdrawn:number;deniedClaims:number;
    qualityFailures:number;knownCostNanos:number;unknownCostJobs:number;firstAt:number;lastAt:number}>();
  const get=(id:string,at:number)=>{
    let a=agents.get(id);
    if(!a){a={completed:0,unresolved:0,withdrawn:0,deniedClaims:0,qualityFailures:0,
      knownCostNanos:0,unknownCostJobs:0,firstAt:at,lastAt:at};agents.set(id,a);}
    a.firstAt=Math.min(a.firstAt,at);a.lastAt=Math.max(a.lastAt,at);return a;
  };
  const seenJobs=new Set<string>();
  for(const e of assignments){
    const a=get(e.evidence,e.at),jobId="commercial-work-"+e.workKey+"-"+e.generation;
    if(seenJobs.has(jobId))continue;
    seenJobs.add(jobId);
    try{
      const attempts=withCommercialJobs(e.evidence,(_jobs,db)=>jobAttempts(db,jobId),true);
      a.knownCostNanos+=attempts.filter(t=>t.status==="actual" && t.costNanos!==null)
        .reduce((sum,t)=>sum+t.costNanos!,0);
      if(!attempts.length || attempts.some(t=>t.status!=="actual" || t.costNanos===null))a.unknownCostJobs++;
    }catch{a.unknownCostJobs++;}
  }
  const assigned=new Map(assignments.map(e=>[e.workKey,e.evidence]));
  const receipts=new Set<string>(),subjects=new Set<string>(),orders=new Set<string>();
  for(const w of work){
    const subject=JSON.stringify([w.subject.kind,w.subject.id]);
    subjects.add(subject);
    if(w.subject.kind==="order")orders.add(w.subject.id);
    const owner=w.claimant??assigned.get(w.key);
    if(!owner)continue;
    const at=history.filter(e=>e.workKey===w.key).at(-1)?.at??now;
    const a=get(owner,at);
    if(w.state==="completed")a.completed++;
    else if(w.state==="withdrawn")a.withdrawn++;
    else a.unresolved++;
  }
  for(const e of history){
    if(e.event==="claimDenied")get(e.evidence,e.at).deniedClaims++;
    if(e.event==="qualityFailed"){
      const owner=assignments.find(a=>a.workKey===e.workKey && a.generation===e.generation)?.evidence;
      if(owner)get(owner,e.at).qualityFailures++;
    }
    if(e.event==="effectConfirmed")receipts.add(e.evidence);
    const owner=assigned.get(e.workKey);
    if(owner && byKey.has(e.workKey))get(owner,e.at);
  }
  const totals={completed:0,unresolved:work.filter(w=>!w.claimant && !assigned.has(w.key) && w.state!=="completed" && w.state!=="withdrawn").length,
    withdrawn:work.filter(w=>!w.claimant && !assigned.has(w.key) && w.state==="withdrawn").length,deniedClaims:0,qualityFailures:0,
    knownCostNanos:0,unknownCostJobs:0};
  for(const a of agents.values()){
    totals.completed+=a.completed;totals.unresolved+=a.unresolved;totals.withdrawn+=a.withdrawn;
    totals.deniedClaims+=a.deniedClaims;totals.qualityFailures+=a.qualityFailures;
    totals.knownCostNanos+=a.knownCostNanos;totals.unknownCostJobs+=a.unknownCostJobs;
  }
  const first=history.length?Math.min(...history.map(e=>e.at)):null;
  const last=history.length?Math.max(...history.map(e=>e.at)):null;
  return {businessId:scope.id,window:{first,last,elapsedMs:first===null?null:(last??first)-first},
    totals,distinctSubjects:subjects.size,distinctOrders:orders.size,distinctConfirmedReceipts:receipts.size,
    agents:[...agents].map(([agentId,a])=>({agentId,...a,elapsedMs:a.lastAt-a.firstAt}))};
}
