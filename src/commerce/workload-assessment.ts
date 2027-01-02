import {createHash} from "node:crypto";

export type Blocker = "buyer input" | "serial review" | "provider throttling" | "funding" | "carrier outage" | "paused" | "other";
type Interval = {start:number;end:number};
export type WorkUnit = {id:string;kind:string;dueAt:number|null;estimateMs:number|null;
  independent:boolean;blocker:Blocker|null;arrivedAt:number};
export type WorkCapacity = {businessId:string;agentId:string;role:string;start:number;end:number;
  unavailable:Interval[];commitments:Interval[];observedAt:number;source:string;kind:"active"|"approved"};
export type Observation = {kind:string;durationMs:number;finishedAt:number};
export type WorkloadInput = {businessId:string;requesterId:string;role:string;now:number;units:WorkUnit[];
  capacity:WorkCapacity[];observations:Observation[];events?:{at:number;kind:"arrival"|"completion"}[];
  uncertainty?:string[]};
export const workloadEvidenceAgeMs=14*86400000;
export const noWorkDeadline=Number.MAX_SAFE_INTEGER;
const growthWindowMs=86400000;
function hash(value:unknown){
  return createHash("sha256").update(JSON.stringify(value,(_,v)=>v && typeof v==="object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))) : v)).digest("hex");
}
function durationIn(intervals:Interval[],start:number,end:number){
  const ranges=intervals.map(i=>({start:Math.max(start,i.start),end:Math.min(end,i.end)}))
    .filter(i=>i.end>i.start).sort((a,b)=>a.start-b.start);
  let total=0,stop=start;
  for(const i of ranges){total+=Math.max(0,i.end-Math.max(stop,i.start));stop=Math.max(stop,i.end);}
  return total;
}
export function assessWorkload(input:WorkloadInput){
  const {now,businessId,requesterId,role}=input;
  const units=[...input.units].sort((a,b)=>a.id.localeCompare(b.id));
  if(new Set(units.map(u=>u.id)).size!==units.length) throw Error("Duplicate work unit");
  const capacity=input.capacity.filter(c=>c.businessId===businessId && c.role===role)
    .sort((a,b)=>a.agentId.localeCompare(b.agentId));
  if(new Set(capacity.map(c=>c.agentId)).size!==capacity.length) throw Error("Duplicate capacity");
  const current=(at:number)=>at>=0 && at<=now && now-at<=workloadEvidenceAgeMs;
  const observations=input.observations.filter(o=>current(o.finishedAt)&&o.durationMs>0);
  const missing=new Set<string>(input.uncertainty??[]);
  const demand=units.filter(u=>u.independent&&!u.blocker);
  const blockers=units.filter(u=>!u.independent||u.blocker).map(u=>({id:u.id,reason:u.blocker??"serial review"}));
  const measured=demand.map(u=>{
    const samples=observations.filter(o=>o.kind===u.kind).map(o=>o.durationMs).sort((a,b)=>a-b);
    const ms=samples.length?samples[Math.floor(samples.length/2)]:u.estimateMs;
    if(!samples.length)missing.add("Observed duration for "+u.kind);
    return {...u,ms:ms!==null && ms>0?ms:null,measured:samples.length>0};
  });
  if(!capacity.length || capacity.some(c=>!current(c.observedAt)))missing.add("Current compatible capacity");
  const usable=capacity.filter(c=>current(c.observedAt));
  const deadlines=[...new Set(demand.flatMap(u=>u.dueAt===null?[]:[u.dueAt]))].sort((a,b)=>a-b);
  const windows=deadlines.map(deadline=>{
    const due=measured.filter(u=>u.dueAt!==null && u.dueAt<=deadline);
    const requiredMs=due.reduce((n,u)=>n+(u.ms??0),0);
    const free=(c:WorkCapacity)=>{
      const start=Math.max(now,c.start),end=Math.min(deadline,c.end);
      return Math.max(0,end-start-durationIn([...c.unavailable,...c.commitments],start,end));
    };
    const totalMs=usable.reduce((n,c)=>n+free(c),0);
    const requesterMs=usable.filter(c=>c.agentId===requesterId).reduce((n,c)=>n+free(c),0);
    const indivisibleGapMs=due.filter(u=>u.dueAt===deadline).reduce((largest,u)=>{
      const best=usable.reduce((n,c)=>Math.max(n,free({...c,end:Math.min(c.end,u.dueAt??deadline)})),0);
      return Math.max(largest,(u.ms??0)-best);
    },0);
    const gapMs=Math.max(0,requiredMs-totalMs,indivisibleGapMs);
    const durations=new Set(due.map(u=>u.ms));
    const one=due[0]?.ms;
    return {deadline,units:due.length,requiredMs,totalMs,requesterMs,gapMs,
      gapUnits:durations.size===1 && one ? Math.ceil(gapMs/one):null,
      indivisibleGapMs,unknown:due.some(u=>u.ms===null),requesterGapMs:Math.max(0,requiredMs-requesterMs)};
  });
  const events=input.events??[];
  const growth=[3,2,1].map(n=>{
    const start=now-n*growthWindowMs,end=start+growthWindowMs;
    return {start,end,arrivals:events.filter(e=>e.at>=start&&e.at<end&&e.kind==="arrival").length,
      completions:events.filter(e=>e.at>=start&&e.at<end&&e.kind==="completion").length};
  });
  const sustained=growth.every(w=>w.arrivals>w.completions);
  const shortage=windows.some(w=>w.gapMs>0&&!w.unknown);
  const reuse=windows.some(w=>w.requesterGapMs>0 && w.gapMs===0 && !w.unknown);
  const uncertain=missing.size>0 || windows.some(w=>w.unknown);
  const recommendation=blockers.length && !demand.length?"block" as const:uncertain?"observe" as const:shortage?"clone" as const:reuse?"reuse" as const:
    sustained && measured.some(u=>u.dueAt===null)?"review-growth" as const:
    "observe" as const;
  const facts={businessId,requesterId,role,units,capacity,observations:[...input.observations]
    .sort((a,b)=>a.finishedAt-b.finishedAt||a.kind.localeCompare(b.kind)||a.durationMs-b.durationMs),
    events:[...events].sort((a,b)=>a.at-b.at||a.kind.localeCompare(b.kind))};
  const risk=windows.map(w=>({deadline:w.deadline,short:w.gapMs>0,requesterShort:w.requesterGapMs>0,unknown:w.unknown}));
  return {revision:hash([facts,risk,recommendation,[...missing].sort()]),businessId,requesterId,role,windows,blockers,
    independent:demand.map(u=>u.id),commitments:usable.flatMap(c=>c.commitments.map(i=>({agentId:c.agentId,...i}))),
    growth,sustained,missing:[...missing].sort(),confidence:uncertain?"low" as const:
      measured.every(u=>u.measured)?"observed" as const:"estimated" as const,
    recommendation,reason:recommendation==="clone"?"Independent work exceeds compatible capacity before a deadline.":
      recommendation==="reuse"?"Other qualified members of this Business have capacity.":
      recommendation==="block"?"Work is waiting on a dependency or resource.":
      recommendation==="review-growth"?"Arrivals exceeded completions for three consecutive days.":
      "No confirmed independent capacity shortage."};
}
export type WorkloadAssessment=ReturnType<typeof assessWorkload> & {
  // When private work has unknown duration, size a request using only the
  // shortage that remains even if that capacity becomes available now.
  provenWindows?:ReturnType<typeof assessWorkload>["windows"];
};
