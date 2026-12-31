import {noWorkDeadline} from "./workload-assessment.js";
import {managedCapacityAllowsAdmission,acceptPendingManagedHandovers} from "./managed-retirement.js";
import {managedAgent} from "./managed-agent.js";
import {readBusinessStaffingNeed} from "./team-staffing-assessment.js";
import {businessStackAssignment} from "../skills/business-stack.js";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { agentDirectory, loadAgent } from "../local-config.js";
import { approvedModelSpending } from "../inference/approved-model-spending.js";
import { OPENAI_MODEL } from "../inference/openai-session.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { chatGptStatus } from "../inference/chatgpt-session.js";
import { capabilityPolicyVersion } from "./capability-authority.js";
import { jobResolvedByOwner } from "../state/jobs.js";
import { capabilityDispatchAvailable, capabilityEffectAdmissible, capabilityScopeDigest, observeCapabilityScope,
  type CapabilityScope, type VerifiedCapabilityOutcome } from "./agent-capabilities.js";
import { operationStore } from "./commercial-store.js";
import { businessWorkMember, businessWorkScope, teamRoster, withCommercialJobs } from "./team-dispatch.js";

type Subject = { kind:string; id:string };
type WorkState = "ready" | "assigned" | "started" | "blocked" | "completed" | "withdrawn";
export type BusinessWork = {
  key:string; businessId:string; subject:Subject; action:string; revision:string; eligible:string[];
  claimant:string|null; generation:number; expiresAt:number|null; state:WorkState;
  jobId:string|null; effectId:string; progress:string; output:string|null;
};
type Row = {
  key:string; businessId:string; kind:string; subjectId:string; action:string; revision:string;
  eligible:string; claimant:string|null; generation:number; expiresAt:number|null; state:WorkState;
  jobId:string|null; effectId:string; progress:string; output:string|null; prompt:string; dueAt:number;
};
export type WorkOffer = {
  businessId:string; subject:Subject; action:string; revision:string; eligible:string[];
  prompt:string; dueAt:number|null; aliases?:string[]; ownerId?:string;
};
export type WorkClaim = BusinessWork & { jobId:string };
const leaseMs=15*60_000;
const hash=(parts:unknown[])=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
function valid(value:string) {
  if (typeof value!=="string" || !value.trim() || value.length>256) throw Error("Invalid work identity.");
  return value;
}
function validEffectReceipt(value:string) {
  if(typeof value!=="string" || !value.trim() || value.length>4_000)throw Error("Invalid provider effect receipt.");
  return value;
}
function time(now:number) {
  if (!Number.isSafeInteger(now) || now<0 || !Number.isSafeInteger(now+leaseMs)) throw Error("Invalid work time.");
}
const financialTaskTerms=new Set(["bank","charge","checkout","financial","finance","invoice","money","order","payment","pay","payout","purchase","receipt","refund","settlement"]);
const customerTaskTerms=new Set(["contact","customer","email","enquiry","lead","mail","quote","reply","thread"]);
function businessWorkRiskClass(kind:string,action:string):CapabilityScope["riskClass"] {
  const terms=new Set(`${kind}:${action}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  if([...terms].some(term=>financialTaskTerms.has(term)))return "financial";
  if([...terms].some(term=>customerTaskTerms.has(term)))return "customer";
  // Caller-defined labels cannot silently inherit the lower, medium-risk gate.
  return "high";
}
function capabilityScope(agentId:string,work:Pick<Row,"businessId"|"kind"|"action"|"revision"|"prompt">):CapabilityScope {
  const config=loadAgent(agentDirectory(agentId));
  const policy=approvedModelSpending(config);
  const provider=policy.monetary?.provider??policy.preferred;
  const model=provider==="openai"?OPENAI_MODEL:provider==="openrouter"?OPENROUTER_MODEL:chatGptStatus().model??"unavailable";
  const riskClass=businessWorkRiskClass(work.kind,work.action);
  return {agentId,businessId:work.businessId,task:`${work.kind}:${work.action}`,
    capabilityVersion:`business-work-v1:${createHash("sha256").update(work.prompt).digest("hex")}`,
    riskClass,policyVersion:capabilityPolicyVersion(config),dataRevision:work.revision,
    route:"business-work",provider,model};
}
export function businessWorkCapabilityScope(agentId:string,work:Pick<WorkOffer,"businessId"|"subject"|"action"|"revision"|"prompt">|
  Pick<BusinessWork,"key"|"businessId"|"subject"|"action"|"revision">):CapabilityScope {
  if("prompt" in work)return capabilityScope(agentId,{businessId:work.businessId,kind:work.subject.kind,
    action:work.action,revision:work.revision,prompt:work.prompt});
  const source=read(db=>exists(db)?db.prepare<[string],Row>("SELECT * FROM business_work WHERE key=?").get(work.key):undefined);
  if(!source)throw Error("Current Business work scope is unavailable.");
  return capabilityScope(agentId,source);
}
function schema(db:Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS business_work_subjects (
    businessId TEXT NOT NULL, kind TEXT NOT NULL, subjectId TEXT NOT NULL, ownerId TEXT,
    PRIMARY KEY(businessId,kind,subjectId));
    CREATE TABLE IF NOT EXISTS business_work_aliases (
    businessId TEXT NOT NULL, kind TEXT NOT NULL, alias TEXT NOT NULL, subjectId TEXT NOT NULL,
    PRIMARY KEY(businessId,kind,alias));
    CREATE TABLE IF NOT EXISTS business_work (
    key TEXT PRIMARY KEY,businessId TEXT NOT NULL,kind TEXT NOT NULL,subjectId TEXT NOT NULL,
    action TEXT NOT NULL,revision TEXT NOT NULL,eligible TEXT NOT NULL,prompt TEXT NOT NULL,dueAt INTEGER NOT NULL,
    claimant TEXT,generation INTEGER NOT NULL DEFAULT 0,expiresAt INTEGER,state TEXT NOT NULL,
    jobId TEXT UNIQUE,effectId TEXT NOT NULL UNIQUE,progress TEXT NOT NULL,output TEXT);
    CREATE INDEX IF NOT EXISTS business_work_ready ON business_work(businessId,state,dueAt);
    CREATE TABLE IF NOT EXISTS business_work_effects (
    effectId TEXT PRIMARY KEY,workKey TEXT NOT NULL,generation INTEGER NOT NULL,state TEXT NOT NULL,receipt TEXT);
    CREATE TABLE IF NOT EXISTS business_work_events (
    sequence INTEGER PRIMARY KEY,workKey TEXT NOT NULL,generation INTEGER NOT NULL,at INTEGER NOT NULL,
    event TEXT NOT NULL,evidence TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS business_work_effect_bindings (
      effectId TEXT PRIMARY KEY,provider TEXT NOT NULL,account TEXT NOT NULL,
      operationId TEXT NOT NULL,reservationId TEXT,executorId TEXT,intentHash TEXT);`);
}
function write<T>(fn:(db:Database.Database)=>T):T {
  return operationStore(true,db=>{schema(db);return db.transaction(()=>fn(db)).immediate();});
}
function read<T>(fn:(db:Database.Database)=>T):T {
  return operationStore(false,db=>db.transaction(()=>fn(db))());
}
function exists(db:Database.Database) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='business_work'").get();
}
function decode(r:Row):BusinessWork {
  return {key:r.key,businessId:r.businessId,subject:{kind:r.kind,id:r.subjectId},action:r.action,
    revision:r.revision,eligible:JSON.parse(r.eligible),claimant:r.claimant,generation:r.generation,
    expiresAt:r.expiresAt,state:r.state,jobId:r.jobId,effectId:r.effectId,progress:r.progress,output:r.output};
}
function row(db:Database.Database,key:string) {
  const r=db.prepare<[string],Row>("SELECT * FROM business_work WHERE key=?").get(key);
  if (!r) throw Error("Unknown Business work.");
  return r;
}
function event(db:Database.Database,r:Row,now:number,name:string,evidence:string) {
  db.prepare("INSERT INTO business_work_events(workKey,generation,at,event,evidence) VALUES(?,?,?,?,?)")
    .run(r.key,r.generation,now,name,evidence);
}
function manager(businessId:string,id:string) {
  if (!businessWorkMember(businessId,id,true)) throw Error("Current Business Manager required.");
}
function resolve(db:Database.Database,businessId:string,subject:Subject) {
  return db.prepare<[string,string,string],{subjectId:string}>(`SELECT subjectId FROM business_work_aliases
    WHERE businessId=? AND kind=? AND alias=?`).get(businessId,subject.kind,subject.id)?.subjectId ?? subject.id;
}
function subjectOwner(db:Database.Database,r:Row) {
  return db.prepare<[string,string,string],{ownerId:string|null}>(`SELECT ownerId FROM business_work_subjects
    WHERE businessId=? AND kind=? AND subjectId=?`).get(r.businessId,r.kind,r.subjectId)?.ownerId;
}
function routedEligibility(db:Database.Database,r:Row,id:string) {
  const candidates=JSON.parse(r.eligible) as string[];
  if(r.kind==="clone-rehearsal"){
    const peer=managedAgent(id);
    return candidates.length===1 && candidates[0]===id && peer?.state==="active" &&
      peer.businessId===r.businessId && peer.origin.kind==="clone" && peer.origin.id===r.subjectId;
  }
  if(candidates.includes(id))return true;
  const target=businessStackAssignment(id);
  const scope=businessWorkScope(r.businessId);
  if(target && (target.business===scope.id || target.business===scope.key) &&
    candidates.some(candidate=>{
      const source=businessStackAssignment(candidate);
      return source?.role===target.role && (source.business===scope.id || source.business===scope.key);
    }))return true;
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='baseline_assignments'").get())return false;
  const assignments=db.prepare<[string],{agentId:string;managerId:string;linkedAgentId:string|null;role:string}>(
    "SELECT agentId,managerId,linkedAgentId,role FROM baseline_assignments WHERE businessId=? AND paused=0 AND resolution IS NULL").all(scope.id);
  const binding=businessStackAssignment(id);
  return assignments.some(a=>candidates.includes(a.agentId) &&
    (id===a.managerId && !a.linkedAgentId || id===a.linkedAgentId ||
     !!binding && (binding.business===scope.id || binding.business===scope.key) && binding.role===a.role));
}
function eligible(db:Database.Database,r:Row,id:string) {
  const owner=subjectOwner(db,r);
  if(!routedEligibility(db,r,id) || owner && owner!==id || !businessWorkMember(r.businessId,id))return false;
  if(r.kind==="staffing-review"){
    const scope=businessWorkScope(r.businessId);
    if(!scope.managerId)return false;
    const assessment=readBusinessStaffingNeed(r.businessId,scope.managerId,r.subjectId);
    return assessment?.decision==="reuse" && assessment.role===businessStackAssignment(id)?.role &&
      assessment.evidence[0]?.reference===r.subjectId && assessment.evidence[0]?.revision===r.revision;
  }
  return true;
}
function current(db:Database.Database,claim:WorkClaim,now:number,states:WorkState[]) {
  time(now);
  const r=row(db,claim.key);
  if (r.businessId!==claim.businessId || r.claimant!==claim.claimant || r.generation!==claim.generation ||
      r.revision!==claim.revision || r.jobId!==claim.jobId || !states.includes(r.state) ||
      !r.claimant || (r.expiresAt??0)<=now || !eligible(db,r,r.claimant)) throw Error("Business work claim is no longer authorized.");
  return r;
}

// Only a current Manager can publish work or change its accepted source.
export function offerBusinessWork(managerId:string,offer:WorkOffer) {
  const {subject,action,revision,prompt,dueAt}=offer;
  const businessId=businessWorkScope(offer.businessId).id;
  [businessId,subject.kind,subject.id,action,revision,...offer.eligible].forEach(valid);
  if (!prompt.trim() || prompt.length>4000) throw Error("Invalid work prompt.");
  if(dueAt!==null)time(dueAt);
  const deadline=dueAt??noWorkDeadline;
  manager(businessId,managerId);
  if (!offer.eligible.length || new Set(offer.eligible).size!==offer.eligible.length) throw Error("Eligible Agents required.");
  if(subject.kind==="clone-rehearsal"){
    const peer=managedAgent(offer.eligible[0]);
    if(offer.ownerId!==undefined || offer.eligible.length!==1 || !peer || peer.state!=="active" || peer.businessId!==businessId ||
      peer.managerId!==managerId || peer.origin.kind!=="clone" || peer.origin.id!==subject.id)
      throw Error("The confirmed clone must own its private rehearsal.");
  }
  if (["thread","order"].includes(subject.kind) && !offer.ownerId) throw Error("Recorded subject owner required.");
  if (offer.ownerId && !businessWorkMember(businessId,offer.ownerId)) throw Error("Invalid subject owner.");
  return write(db=>{
    const subjectId=resolve(db,businessId,subject);
    const owner=db.prepare<[string,string,string],{ownerId:string|null}>(`SELECT ownerId FROM business_work_subjects
      WHERE businessId=? AND kind=? AND subjectId=?`).get(businessId,subject.kind,subjectId);
    if (owner && owner.ownerId!==(offer.ownerId??null)) throw Error("Recorded subject owner requires handover.");
    db.prepare("INSERT OR IGNORE INTO business_work_subjects VALUES(?,?,?,?)")
      .run(businessId,subject.kind,subjectId,offer.ownerId??null);
    for (const alias of [subjectId,...(offer.aliases??[])]) {
      valid(alias);
      const resolved=resolve(db,businessId,{kind:subject.kind,id:alias});
      const existing=db.prepare("SELECT 1 FROM business_work_subjects WHERE businessId=? AND kind=? AND subjectId=?")
        .get(businessId,subject.kind,alias);
      if (resolved!==alias && resolved!==subjectId || existing && alias!==subjectId) throw Error("Conflicting work alias.");
      db.prepare("INSERT OR IGNORE INTO business_work_aliases VALUES(?,?,?,?)").run(businessId,subject.kind,alias,subjectId);
    }
    const key=hash([businessId,subject.kind,subjectId,action]), effectId="business-effect-"+key;
    const prior=db.prepare<[string],Row>("SELECT * FROM business_work WHERE key=?").get(key);
    if (prior) {
      if (prior.revision===revision) {
        if (prior.prompt!==prompt || prior.eligible!==JSON.stringify(offer.eligible))
          throw Error("Work revision already describes different inputs.");
        return decode(prior);
      }
      if (prior.state==="completed") throw Error("Completed action cannot be repeated.");
      db.prepare(`UPDATE business_work SET revision=?,eligible=?,prompt=?,dueAt=?,generation=generation+1,
        state='blocked',progress='Source changed; reconcile prior work.',expiresAt=NULL WHERE key=?`)
        .run(revision,JSON.stringify(offer.eligible),prompt,deadline,key);
      const changed=row(db,key);event(db,changed,Date.now(),"sourceChanged",revision);return decode(changed);
    }
    db.prepare(`INSERT INTO business_work(key,businessId,kind,subjectId,action,revision,eligible,prompt,dueAt,
      state,effectId,progress) VALUES(?,?,?,?,?,?,?,?,?,'ready',?,'Awaiting claim')`)
      .run(key,businessId,subject.kind,subjectId,action,revision,JSON.stringify(offer.eligible),prompt,deadline,effectId);
    event(db,row(db,key),Date.now(),"arrived","Work offered");
    return decode(row(db,key));
  });
}

// Reserve first. A crash before queue insertion leaves the same reservation
// available to its original Agent for idempotent enqueue.
export function dispatchBusinessWork(businessId:string,agentId:string,now:number):WorkClaim|undefined {
  time(now);
  try { businessId=businessWorkScope(businessId).id; } catch { return; }
  if (!businessWorkMember(businessId,agentId)) return;
  return withCommercialJobs(agentId,(jobs,agentDb)=>{
    if (jobs.running()) return;
    const queued=jobs.next(false);
    acceptPendingManagedHandovers(businessId,agentId,now);
    const claim=write(db=>{
      const rows=db.prepare<[string],Row>(`SELECT * FROM business_work WHERE businessId=?
        AND state IN ('ready','assigned') ORDER BY dueAt,rowid`).all(businessId);
      for (const r of rows) {
        if (r.state==="assigned") {
          if (r.claimant===agentId) {
            const scope=capabilityScope(agentId,r);
            observeCapabilityScope(agentDb,scope,now);
            const existingJob=jobs.get(r.jobId??"");
            if ((r.expiresAt??0)>now && eligible(db,r,agentId) &&
                capabilityDispatchAvailable(agentDb,scope,now) && (!queued || queued.id===r.jobId) &&
                (!existingJob?.capabilityScopeJson ||
                  capabilityScopeDigest(JSON.parse(existingJob.capabilityScopeJson))===capabilityScopeDigest(scope)))
              return decode(r) as WorkClaim;
          }
          if (r.claimant!==agentId && routedEligibility(db,r,agentId) && !subjectOwner(db,r))
            event(db,r,now,"claimDenied",agentId);
          continue;
        }
        if(queued)return;
        const scope=capabilityScope(agentId,r);
        observeCapabilityScope(agentDb,scope,now);
        if (!managedCapacityAllowsAdmission(businessId,agentId) || !eligible(db,r,agentId) ||
            !capabilityDispatchAvailable(agentDb,scope,now)) continue;
        const generation=r.generation+1, jobId="commercial-work-"+r.key+"-"+generation;
        db.prepare(`UPDATE business_work SET claimant=?,generation=?,expiresAt=?,state='assigned',jobId=?,progress='Queued'
          WHERE key=?`).run(agentId,generation,now+leaseMs,jobId,r.key);
        const assigned=row(db,r.key);event(db,assigned,now,"assigned",agentId);return decode(assigned) as WorkClaim;
      }
    });
    if (!claim) return;
    const source=read(db=>row(db,claim.key));
    const scope=capabilityScope(agentId,source);
    const existingJob=jobs.get(claim.jobId);
    if(existingJob && !existingJob.capabilityScopeJson && (existingJob.state!=="queued" || existingJob.attempts>0)) {
      write(db=>{
        const currentRow=row(db,claim.key);
        if(currentRow.jobId!==claim.jobId || currentRow.claimant!==claim.claimant || currentRow.generation!==claim.generation)
          throw Error("Business work changed before capability scope recovery.");
        db.prepare("UPDATE business_work SET state='blocked',expiresAt=NULL,progress='Original Job needs scoped capability recovery' WHERE key=?")
          .run(currentRow.key);
        const updated=row(db,currentRow.key);
        event(db,updated,now,"capabilityRecoveryRequired",claim.jobId);
      });
      return;
    }
    jobs.enqueueOnce(claim.jobId,source.prompt,undefined,{capabilityScope:scope});
    return claim;
  });
}
// Expiry permits inspection. Only an unstarted Job with no attempts can be
// reassigned automatically. All other outcomes retain their original identity.
export function recoverExpiredBusinessWork(businessId:string,now:number):BusinessWork[] {
  time(now);
  businessId=businessWorkScope(businessId).id;
  return write(db=>{
    const rows=db.prepare<[string,number],Row>(`SELECT * FROM business_work WHERE businessId=?
      AND state IN ('assigned','started') AND expiresAt<=?`).all(businessId,now);
    const recovered:BusinessWork[]=[];
    for (const r of rows) {
      if (!r.claimant || !businessWorkMember(businessId,r.claimant)) continue;
      let job:ReturnType<import("../state/jobs.js").JobStore["get"]>;
      try { job=withCommercialJobs(r.claimant,jobs=>r.jobId ? jobs.get(r.jobId) : undefined,true); }
      catch { continue; }
      const effect=db.prepare<[string],{state:string}>("SELECT state FROM business_work_effects WHERE effectId=?").get(r.effectId);
      if (job?.state==="succeeded" && job.output?.trim() && !jobResolvedByOwner(job) && (!effect || effect.state==="confirmed")) {
        db.prepare(`UPDATE business_work SET generation=generation+1,state='completed',expiresAt=NULL,
          progress='Recovered verified Job result',output=? WHERE key=?`).run(job.output,r.key);
        event(db,row(db,r.key),now,"completed","Recovered verified Job result");
      } else if (r.state==="assigned" && (!job || job.state==="queued" && job.attempts===0) && !effect) {
        db.prepare(`UPDATE business_work SET generation=generation+1,state='ready',claimant=NULL,jobId=NULL,
          expiresAt=NULL,progress='Recovered before execution' WHERE key=?`).run(r.key);
      } else {
        db.prepare(`UPDATE business_work SET generation=generation+1,state='blocked',expiresAt=NULL,
          progress='Interrupted work requires reconciliation' WHERE key=?`).run(r.key);
      }
      const changed=row(db,r.key);
      event(db,changed,now,"recovered",changed.progress);
      recovered.push(decode(changed));
    }
    return recovered;
  });
}
export function dispatchAvailableBusinessWork(now:number) {
  time(now);
  if (!read(db=>exists(db) && !!db.prepare("SELECT 1 FROM business_work WHERE state IN ('ready','assigned') LIMIT 1").get()))
    return [];
  const dispatched:WorkClaim[]=[];
  for (const team of teamRoster()) {
    try { recoverExpiredBusinessWork(team.businessId,now); } catch { /* Preserve unavailable obligations. */ }
    for (const agentId of [team.managerId,...team.agentIds]) {
      try {
        const claim=dispatchBusinessWork(team.businessId,agentId,now);
        if (claim) dispatched.push(claim);
      } catch { /* An unavailable Agent must not block the rest of the Team. */ }
    }
  }
  return dispatched;
}
export function businessWorkClaims(businessId:string):BusinessWork[] {
  businessId=businessWorkScope(businessId).id;
  return read(db=>!exists(db)?[]:db.prepare<[string],Row>("SELECT * FROM business_work WHERE businessId=? ORDER BY rowid")
    .all(businessId).map(decode));
}
// A Business effect receipt contributes production evidence only after the
// exact live Agent Job and scoped Business action have both committed.
export function verifiedBusinessWorkCapabilityOutcome(agentId:string,jobId:string):VerifiedCapabilityOutcome|undefined {
  if(process.env.ARCHIPELAGO_FIXTURE_URL)return;
  const job=withCommercialJobs(agentId,jobs=>jobs.get(jobId),true);
  if(!job || job.state!=="succeeded" || job.executionOrigin!=="live" || !job.output?.trim() || !job.capabilityScopeJson)return;
  let scope:CapabilityScope;
  try { scope=JSON.parse(job.capabilityScopeJson) as CapabilityScope; } catch { return; }
  try { if(scope.agentId!==agentId || capabilityScopeDigest(scope)!==capabilityScopeDigest(capabilityScope(agentId,
    read(db=>db.prepare<[string,string],Row>("SELECT * FROM business_work WHERE claimant=? AND jobId=?").get(agentId,jobId)!))))return; }
  catch { return; }
  return read(db=>{
    if(!exists(db))return;
    const r=db.prepare<[string,string],Row>("SELECT * FROM business_work WHERE claimant=? AND jobId=?").get(agentId,jobId);
    if(!r || r.state!=="completed" || r.output!==job.output)return;
    const effect=db.prepare<[string],{state:string;receipt:string|null}>(
      "SELECT state,receipt FROM business_work_effects WHERE effectId=?").get(r.effectId);
    const binding=db.prepare<[string],{provider:string;account:string;operationId:string;reservationId:string|null;
      executorId:string|null;intentHash:string|null}>(
      "SELECT provider,account,operationId,reservationId,executorId,intentHash FROM business_work_effect_bindings WHERE effectId=?").get(r.effectId);
    if(effect?.state!=="confirmed" || !effect.receipt || !binding || binding.executorId!==agentId || !binding.intentHash)return;
    let receipt:unknown;
    try { receipt=JSON.parse(effect.receipt); } catch { return; }
    if(!receipt || typeof receipt!=="object" || Array.isArray(receipt))return;
    const data=receipt as Record<string,unknown>;
    const qualityDigest=createHash("sha256").update(job.output!).digest("hex");
    if(data.version!==1 || data.agentId!==agentId || data.businessId!==r.businessId || data.workKey!==r.key ||
       data.effectId!==r.effectId || data.jobId!==jobId || typeof data.reference!=="string" || !data.reference.trim() ||
       data.operationId!==binding.operationId || data.intentHash!==binding.intentHash ||
       typeof data.accepted!=="boolean" || typeof data.settled!=="boolean" || typeof data.reversed!=="boolean" ||
       typeof data.currency!=="string" || !/^[A-Z]{3}$/.test(data.currency) ||
       typeof data.costCurrency!=="string" || !/^[A-Z]{3}$/.test(data.costCurrency) ||
       !Number.isSafeInteger(data.revenueNanos) || (data.revenueNanos as number)<0 ||
       !Number.isSafeInteger(data.costNanos) || (data.costNanos as number)<0 ||
       typeof data.ownerCorrection!=="boolean" || data.qualityDigest!==qualityDigest)return;
    if(data.failureSeverity!==undefined && data.failureSeverity!=="critical" && data.failureSeverity!=="noncritical")return;
    const evidenceDigest=createHash("sha256").update(JSON.stringify({receipt,effectId:r.effectId,binding})).digest("hex");
    return {scope,outcomeId:`${r.effectId}:${r.generation}`,jobId,reference:data.reference,accepted:data.accepted,
      settled:data.settled,reversed:data.reversed,currency:data.currency,costCurrency:data.costCurrency,
      revenueNanos:data.revenueNanos as number,costNanos:data.costNanos as number,
      ownerCorrection:data.ownerCorrection,qualityDigest,evidenceDigest,
      ...(data.failureSeverity?{failureSeverity:data.failureSeverity as "critical"|"noncritical"}:{})};
  });
}
function byJob(db:Database.Database,agentId:string,jobId:string):WorkClaim {
  const r=db.prepare<[string,string],Row>("SELECT * FROM business_work WHERE claimant=? AND jobId=?").get(agentId,jobId);
  if (!r) throw Error("Business work does not belong to this Agent.");
  return decode(r) as WorkClaim;
}
export function businessWorkAllowed(agentId:string,jobId:string,now=Date.now()) {
  if (!capabilityWorkAllowed(agentId,jobId,now)) return false;
  try {
    return read(db=>{
      const c=byJob(db,agentId,jobId);
      if (c.state==="completed") return businessWorkMember(c.businessId,agentId);
      current(db,c,now,["assigned","started"]);return true;
    });
  } catch { return false; }
}
function capabilityWorkAllowed(agentId:string,jobId:string,now:number) {
  try {
    const work=read(db=>{
      if(!exists(db))return;
      const r=db.prepare<[string,string],Row>("SELECT * FROM business_work WHERE claimant=? AND jobId=?").get(agentId,jobId);
      return r;
    });
    if(!work)return false;
    const currentScope=capabilityScope(agentId,work);
    return withCommercialJobs(agentId,(jobs,db)=>{
      const job=jobs.get(jobId);
      if(!job?.capabilityScopeJson)return false;
      let pinned:CapabilityScope;
      try { pinned=JSON.parse(job.capabilityScopeJson) as CapabilityScope; } catch { return false; }
      return capabilityScopeDigest(pinned)===capabilityScopeDigest(currentScope) &&
        capabilityEffectAdmissible(db,jobId,now);
    },true);
  } catch { return false; }
}
export function startBusinessWork(agentId:string,jobId:string,now:number):
  {kind:"started";claim:WorkClaim}|{kind:"completed";output:string} {
  read(db=>byJob(db,agentId,jobId));
  if(!capabilityWorkAllowed(agentId,jobId,now))throw Error("Current capability qualification does not allow this Job to start.");
  return write(db=>{
    const c=byJob(db,agentId,jobId);
    if (c.state==="completed" && c.output!==null) return {kind:"completed",output:c.output};
    const r=current(db,c,now,["assigned"]);
    db.prepare("UPDATE business_work SET state='started',progress='Running' WHERE key=?").run(r.key);
    event(db,r,now,"started",agentId);
    return {kind:"started",claim:{...c,state:"started",progress:"Running"}};
  });
}
export function renewBusinessWork(claim:WorkClaim,now:number,progress="Running") {
  write(db=>{
    const r=current(db,claim,now,["started"]);
    db.prepare("UPDATE business_work SET expiresAt=?,progress=? WHERE key=?").run(now+leaseMs,valid(progress),r.key);
  });
}
export function completeBusinessWork(claim:WorkClaim,output:string,now:number) {
  if (typeof output!=="string" || !output.trim()) throw Error("Result evidence required.");
  write(db=>{
    const r=current(db,claim,now,["started"]);
    if (db.prepare("SELECT 1 FROM business_work_effects WHERE effectId=? AND state='unknown'").get(r.effectId))
      throw Error("Reconcile the external effect first.");
    db.prepare("UPDATE business_work SET state='completed',progress='Completed',output=? WHERE key=?").run(output,r.key);
    event(db,r,now,"completed","Result recorded");
  });
}
// External adapters must record uncertainty before dispatch and reconcile the
// same effect identity with a provider receipt. A lease never authorizes resend.
export type BusinessEffectBinding = {provider:string;account:string;operationId:string;reservationId:string|null;executorId?:string;intentHash?:string};
export function beginBusinessEffect(claim:WorkClaim,now:number,binding?:BusinessEffectBinding) {
  if (!claim.claimant || !claim.jobId || !capabilityWorkAllowed(claim.claimant,claim.jobId,now)) {
    throw Error("Current capability qualification does not allow this effect.");
  }
  return write(db=>{
    const r=current(db,claim,now,["started"]);
    const prior=db.prepare<[string],{state:string}>("SELECT state FROM business_work_effects WHERE effectId=?").get(r.effectId);
    if (prior && prior.state!=="not-dispatched") throw Error("Effect already attempted. Reconcile its original identity.");
    db.prepare(`INSERT INTO business_work_effects VALUES(?,?,?,'unknown',NULL)
      ON CONFLICT(effectId) DO UPDATE SET generation=excluded.generation,state='unknown',receipt=NULL`)
      .run(r.effectId,r.key,r.generation);
    if (binding) {
      [binding.provider,binding.account,binding.operationId,...(binding.reservationId?[binding.reservationId]:[])].forEach(valid);
      if(binding.executorId!==undefined || binding.intentHash!==undefined) {
        if(binding.executorId!==claim.claimant || !binding.intentHash || !/^[a-f0-9]{64}$/.test(binding.intentHash))
          throw Error("Capability evidence requires the recorded executor and exact intent digest.");
      }
      const priorBinding=db.prepare<[string],BusinessEffectBinding & {executorId:string|null;intentHash:string|null}>(
        "SELECT provider,account,operationId,reservationId,executorId,intentHash FROM business_work_effect_bindings WHERE effectId=?").get(r.effectId);
      const normalized={provider:binding.provider,account:binding.account,operationId:binding.operationId,
        reservationId:binding.reservationId,executorId:binding.executorId??null,intentHash:binding.intentHash??null};
      if (priorBinding && (priorBinding.provider!==normalized.provider || priorBinding.account!==normalized.account ||
          priorBinding.operationId!==normalized.operationId || priorBinding.reservationId!==normalized.reservationId ||
          priorBinding.executorId!==normalized.executorId || priorBinding.intentHash!==normalized.intentHash))
        throw Error("Effect binding cannot change.");
      db.prepare(`INSERT OR IGNORE INTO business_work_effect_bindings
        (effectId,provider,account,operationId,reservationId,executorId,intentHash) VALUES(?,?,?,?,?,?,?)`)
        .run(r.effectId,binding.provider,binding.account,binding.operationId,binding.reservationId,binding.executorId??null,binding.intentHash??null);
    }
    event(db,r,now,"effectStarted",r.effectId);
    return r.effectId;
  });
}
export function confirmBusinessEffect(claim:WorkClaim,receipt:string,now:number) {
  validEffectReceipt(receipt);
  write(db=>{
    const r=current(db,claim,now,["started"]);
    const changed=db.prepare(`UPDATE business_work_effects SET state='confirmed',receipt=?
      WHERE effectId=? AND generation=? AND state='unknown'`).run(receipt,r.effectId,r.generation).changes;
    if (!changed) throw Error("No matching effect to confirm.");
    event(db,r,now,"effectConfirmed",receipt);
  });
}

// The adapter must inspect the original provider account without dispatching.
// An inconclusive lookup never changes the effect or releases its reservation.
export async function reconcileBoundBusinessEffect(managerId:string,work:BusinessWork,now:number,
  inspect:(binding:BusinessEffectBinding,effectId:string)=>Promise<
    {kind:"confirmed";binding:BusinessEffectBinding;receipt:string} |
    {kind:"not-dispatched";binding:BusinessEffectBinding;evidence:string} | {kind:"unknown"}>) {
  time(now);
  const { key, businessId } = work;
  manager(businessId,managerId);
  function checkedClaim(db:Database.Database) {
    const r=row(db,key);
    if (r.key!==work.key || r.businessId!==businessId || r.businessId!==work.businessId ||
        r.effectId!==work.effectId || r.generation!==work.generation || r.jobId!==work.jobId ||
        r.claimant!==work.claimant || r.revision!==work.revision || r.action!==work.action ||
        r.kind!==work.subject.kind || r.subjectId!==work.subject.id ||
        r.state!=="blocked" && (r.expiresAt??Infinity)>now) throw Error("Claim changed.");
    return r;
  }
  // Recovery may advance the claim generation without starting a new effect.
  // Pin the original attempt independently of the current claim.
  function attempt(db:Database.Database,r:Row) {
    return db.prepare<[string,string],BusinessEffectBinding & {generation:number}>(`
      SELECT e.generation,b.provider,b.account,b.operationId,b.reservationId,b.executorId,b.intentHash
      FROM business_work_effects e JOIN business_work_effect_bindings b USING(effectId)
      WHERE e.effectId=? AND e.workKey=? AND e.state='unknown' AND e.receipt IS NULL`).get(r.effectId,r.key);
  }
  const original=read(db=>{
    const claim=checkedClaim(db);
    const effect=attempt(db,claim);
    if (!effect) throw Error("Original provider binding required.");
    return {claim,effect};
  });
  const { generation, ...binding }=original.effect;
  const result=await inspect({...binding},original.claim.effectId);
  if (result.kind==="unknown") return false;
  if (!isDeepStrictEqual(result.binding,binding)) throw Error("Provider evidence does not match.");
  const evidence=result.kind==="confirmed"?validEffectReceipt(result.receipt):valid(result.evidence);
  return write(db=>{
    manager(businessId,managerId);
    const r=checkedClaim(db);
    if (!isDeepStrictEqual(r,original.claim)) throw Error("Claim changed.");
    if (!isDeepStrictEqual(attempt(db,r),original.effect)) throw Error("Effect changed.");
    const changed=db.prepare(`UPDATE business_work_effects SET state=?,receipt=?
      WHERE effectId=? AND workKey=? AND generation=? AND state='unknown'`)
      .run(result.kind,evidence,r.effectId,r.key,generation).changes;
    if (!changed) throw Error("Effect changed.");
    event(db,r,now,"effectReconciled",evidence);
    return true;
  });
}

// A Manager must establish what happened before an expired or superseded
// claim can be reused. Evidence remains in the event history.
export function reconcileBusinessWork(managerId:string,claim:BusinessWork,decision:
  {kind:"retry-safe"; evidence:string; noDispatchConfirmed?:boolean} |
  {kind:"completed"; evidence:string; output:string; receipt?:string} |
  {kind:"unknown"; evidence:string},now:number) {
  time(now); valid(decision.evidence); manager(claim.businessId,managerId);
  return write(db=>{
    const r=row(db,claim.key);
    if (r.businessId!==claim.businessId || r.generation!==claim.generation || r.jobId!==claim.jobId ||
        r.state==="completed" || r.state==="withdrawn") throw Error("Claim changed.");
    if (r.state!=="blocked" && (r.expiresAt??Infinity)>now) throw Error("Live claim cannot be reclaimed.");
    const effect=db.prepare<[string],{state:string}>("SELECT state FROM business_work_effects WHERE effectId=?").get(r.effectId);
    if (decision.kind==="retry-safe") {
      if (effect?.state==="confirmed" || effect?.state==="unknown")
        throw Error("Reconcile the original external effect first.");
      if (effect?.state==="unknown") db.prepare("UPDATE business_work_effects SET state='not-dispatched',receipt=? WHERE effectId=?")
        .run(decision.evidence,r.effectId);
      db.prepare(`UPDATE business_work SET generation=generation+1,state='ready',claimant=NULL,jobId=NULL,
        expiresAt=NULL,progress='Reconciled for retry' WHERE key=?`).run(r.key);
    } else if (decision.kind==="completed") {
      if (!decision.output.trim() || effect?.state==="unknown")
        throw Error("Result and any external receipt are required.");
      if (effect?.state==="unknown") db.prepare("UPDATE business_work_effects SET state='confirmed',receipt=? WHERE effectId=?")
        .run(valid(decision.receipt!),r.effectId);
      db.prepare(`UPDATE business_work SET generation=generation+1,state='completed',expiresAt=NULL,
        progress='Reconciled',output=? WHERE key=?`).run(decision.output,r.key);
    } else {
      db.prepare(`UPDATE business_work SET generation=generation+1,state='blocked',expiresAt=NULL,
        progress='External outcome requires reconciliation' WHERE key=?`).run(r.key);
    }
    const changed=row(db,r.key);event(db,changed,now,"reconciled",decision.kind+": "+decision.evidence);
    if(decision.kind==="completed")event(db,changed,now,"completed","Reconciled result");
    return decode(changed);
  });
}

export function handoverBusinessSubject(businessId:string,managerId:string,subject:Subject,
  from:string,to:string,evidence:string,now:number) {
  if(subject.kind==="clone-rehearsal")throw Error("Private rehearsal cannot be transferred.");
  businessId=businessWorkScope(businessId).id;
  time(now); valid(evidence); manager(businessId,managerId);
  if (from===to || !businessWorkMember(businessId,to)) throw Error("Invalid successor.");
  write(db=>{
    const id=resolve(db,businessId,subject);
    const changed=db.prepare(`UPDATE business_work_subjects SET ownerId=? WHERE businessId=? AND kind=? AND subjectId=? AND ownerId=?`)
      .run(to,businessId,subject.kind,id,from).changes;
    if (!changed) throw Error("Subject ownership changed.");
    const rows=db.prepare<[string,string,string],Row>("SELECT * FROM business_work WHERE businessId=? AND kind=? AND subjectId=?")
      .all(businessId,subject.kind,id);
    for (const r of rows) {
      if (r.state==="completed" || r.state==="withdrawn") continue;
      const state=r.state==="ready" ? "ready" : "blocked";
      const eligible=JSON.parse(r.eligible) as string[];
      const transferred=[...new Set(eligible.map(id=>id===from?to:id))];
      db.prepare(`UPDATE business_work SET generation=generation+1,state=?,expiresAt=NULL,eligible=?,
        progress='Ownership transferred; review prior work.' WHERE key=?`).run(state,JSON.stringify(transferred),r.key);
      event(db,row(db,r.key),now,"handover",from+" to "+to+": "+evidence);
    }
  });
}

export function withdrawBusinessWork(managerId:string,work:BusinessWork,evidence:string,now:number) {
  time(now);valid(evidence);manager(work.businessId,managerId);
  write(db=>{
    const r=row(db,work.key);
    if (r.businessId!==work.businessId || r.generation!==work.generation || r.state==="completed")
      throw Error("Work changed.");
    db.prepare(`UPDATE business_work SET generation=generation+1,state='withdrawn',expiresAt=NULL,
      progress='Withdrawn; preserve prior effects' WHERE key=?`).run(r.key);
    event(db,row(db,r.key),now,"withdrawn",evidence);
  });
}

export function businessWorkHistory(businessId:string) {
  businessId=businessWorkScope(businessId).id;
  return read(db=>!exists(db)?[]:db.prepare<[string],{workKey:string;generation:number;at:number;event:string;evidence:string}>(`
    SELECT e.workKey,e.generation,e.at,e.event,e.evidence FROM business_work_events e
    JOIN business_work w ON w.key=e.workKey WHERE w.businessId=? ORDER BY e.sequence`).all(businessId));
}
