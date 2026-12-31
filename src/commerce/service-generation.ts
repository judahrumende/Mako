import {createHash,randomUUID} from "node:crypto";
import type Database from "better-sqlite3";

const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const leaseMs=120_000;

export type ServiceGenerationContext={
  reference:string;
  version:number;
  correctionId:string|null;
  contractHash:string|null;
  intentHash:string;
  acceptedInputHash:string;
  sourceInputHash:string;
  observedInputHash:string;
  serviceDecisionVersion:number;
  commercialRevision:number|null;
};
export type ServiceGenerationClaim={
  status:"claimed"|"busy"|"verified";
  jobId:string;
  claim?:string;
  attemptId?:string;
  number?:number;
};
export type ServiceGenerationState="running"|"verified"|"held"|"needs_review";
export type ServiceGenerationAttemptState="running"|"verified"|"held"|"failed"|"abandoned";
export type ServiceGenerationAttemptEvidence={
  id:string;number:number;version:number;correctionId:string|null;state:ServiceGenerationAttemptState;
  contractHash:string|null;intentHash:string;acceptedInputHash:string;sourceInputHash:string;observedInputHash:string;
  serviceDecisionVersion:number;commercialRevision:number|null;startedAt:number;finishedAt:number|null;
  artifactChecksum:string|null;failureCode:string|null;
};
export type ServiceGenerationEvidence={
  jobId:string;reference:string;state:ServiceGenerationState;contractHash:string|null;intentHash:string;
  acceptedInputHash:string;attemptCount:number;artifactChecksum:string|null;objective:{serviceId:string;scope:string};
  attempts:ServiceGenerationAttemptEvidence[];
};

export function ensureServiceGenerationSchema(db:Database.Database){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_orders'").get())return;
  const columns=db.prepare<[],{name:string}>("PRAGMA table_info(service_orders)").all();
  if(!columns.some(column=>column.name==="generationJobId"))db.exec("ALTER TABLE service_orders ADD COLUMN generationJobId TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS service_generation_jobs(
    jobId TEXT PRIMARY KEY,reference TEXT NOT NULL UNIQUE REFERENCES service_orders(reference),
    contractHash TEXT,intentHash TEXT NOT NULL,acceptedInputHash TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','verified','held','needs_review')),
    attemptCount INTEGER NOT NULL DEFAULT 0,claim TEXT,leaseUntil INTEGER,version INTEGER NOT NULL DEFAULT 1,
    artifactChecksum TEXT,failureCode TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL,
    CHECK((state='running')=(claim IS NOT NULL AND leaseUntil IS NOT NULL)))`);
  db.exec(`CREATE TABLE IF NOT EXISTS service_generation_attempts(
    id TEXT PRIMARY KEY,jobId TEXT NOT NULL REFERENCES service_generation_jobs(jobId),number INTEGER NOT NULL,
    version INTEGER NOT NULL,correctionId TEXT,claim TEXT NOT NULL UNIQUE,
    contractHash TEXT,intentHash TEXT NOT NULL,acceptedInputHash TEXT NOT NULL,sourceInputHash TEXT NOT NULL,
    observedInputHash TEXT NOT NULL,serviceDecisionVersion INTEGER NOT NULL,commercialRevision INTEGER,
    state TEXT NOT NULL CHECK(state IN ('running','verified','held','failed','abandoned')),
    startedAt INTEGER NOT NULL,finishedAt INTEGER,artifactChecksum TEXT,failureCode TEXT,
    UNIQUE(jobId,number))`);
}

const jobIdFor=(reference:string)=>"SJ"+hash(JSON.stringify(["service-generation-v1",reference])).slice(0,24).toUpperCase();

export function claimServiceGeneration(db:Database.Database,context:ServiceGenerationContext,allowVerifiedRetry=false,now=Date.now()):ServiceGenerationClaim{
  ensureServiceGenerationSchema(db);
  const jobId=jobIdFor(context.reference);
  const existing=db.prepare<[string],{
    jobId:string;reference:string;contractHash:string|null;intentHash:string;acceptedInputHash:string;
    state:ServiceGenerationState;attemptCount:number;claim:string|null;leaseUntil:number|null;version:number;
  }>("SELECT * FROM service_generation_jobs WHERE reference=?").get(context.reference);
  if(existing && (existing.contractHash!==context.contractHash || existing.intentHash!==context.intentHash ||
    existing.acceptedInputHash!==context.sourceInputHash))throw Error("Service generation contract lineage changed.");
  if(existing?.state==="running" && (existing.leaseUntil??0)>now)return {status:"busy",jobId:existing.jobId};
  if(existing?.state==="verified" && !allowVerifiedRetry && context.version===existing.version)
    return {status:"verified",jobId:existing.jobId};
  if(existing?.state==="running" && existing.claim){
    db.prepare("UPDATE service_generation_attempts SET state='abandoned',finishedAt=?,failureCode='claim_expired' WHERE jobId=? AND claim=? AND state='running'")
      .run(now,existing.jobId,existing.claim);
  }
  const number=(existing?.attemptCount??0)+1;
  const claim=randomUUID();
  const attemptId=existing?.jobId??jobId;
  const id=attemptId+"-attempt-"+number;
  const deadline=now+leaseMs;
  if(existing){
    db.prepare(`UPDATE service_generation_jobs SET state='running',attemptCount=?,claim=?,leaseUntil=?,version=?,
      artifactChecksum=NULL,failureCode=NULL,updatedAt=? WHERE jobId=?`).run(number,claim,deadline,context.version,now,existing.jobId);
  }else{
    db.prepare(`INSERT INTO service_generation_jobs(jobId,reference,contractHash,intentHash,acceptedInputHash,
      state,attemptCount,claim,leaseUntil,version,createdAt,updatedAt) VALUES(?,?,?,?,?,'running',1,?,?,?,?,?)`)
      .run(jobId,context.reference,context.contractHash,context.intentHash,context.sourceInputHash,claim,deadline,
        context.version,now,now);
  }
  const activeJobId=existing?.jobId??jobId;
  const orderLink=db.prepare<[string],{generationJobId:string|null}>(
    "SELECT generationJobId FROM service_orders WHERE reference=?").get(context.reference)?.generationJobId;
  if(context.version===1 || orderLink){
    db.prepare("UPDATE service_orders SET generationJobId=? WHERE reference=? AND (generationJobId IS NULL OR generationJobId=?)")
      .run(activeJobId,context.reference,activeJobId);
    const linked=db.prepare<[string],{generationJobId:string|null}>(
      "SELECT generationJobId FROM service_orders WHERE reference=?").get(context.reference);
    if(linked?.generationJobId!==activeJobId)throw Error("Service generation Job is bound to a different order.");
  }
  const activeAttemptId=activeJobId+"-attempt-"+number;
  db.prepare(`INSERT INTO service_generation_attempts(id,jobId,number,version,correctionId,claim,contractHash,intentHash,
    acceptedInputHash,sourceInputHash,observedInputHash,serviceDecisionVersion,commercialRevision,state,startedAt)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'running',?)`)
    .run(activeAttemptId,activeJobId,number,context.version,context.correctionId,claim,context.contractHash,
      context.intentHash,context.acceptedInputHash,context.sourceInputHash,context.observedInputHash,
      context.serviceDecisionVersion,context.commercialRevision,now);
  return {status:"claimed",jobId:activeJobId,claim,attemptId:activeAttemptId,number};
}

export function finishServiceGeneration(db:Database.Database,jobId:string,claim:string,
  state:Exclude<ServiceGenerationState,"running">,artifactChecksum:string|null,failureCode:string|null,now=Date.now(),
  attemptStateOverride?:Exclude<ServiceGenerationAttemptState,"running">){
  const attemptState=attemptStateOverride??(state==="needs_review"?"failed":state);
  const attempt=db.prepare("UPDATE service_generation_attempts SET state=?,finishedAt=?,artifactChecksum=?,failureCode=? WHERE jobId=? AND claim=? AND state='running'")
    .run(attemptState,now,artifactChecksum,failureCode,jobId,claim);
  const job=db.prepare("UPDATE service_generation_jobs SET state=?,claim=NULL,leaseUntil=NULL,artifactChecksum=?,failureCode=?,updatedAt=? WHERE jobId=? AND claim=? AND state='running'")
    .run(state,artifactChecksum,failureCode,now,jobId,claim);
  if(attempt.changes!==1 || job.changes!==1)throw Error("Service generation claim lost.");
}

export function serviceGenerationForOrder(db:Database.Database,reference:string):ServiceGenerationEvidence|undefined{
  const table=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_generation_jobs'").get();
  if(!table)return;
  const job=db.prepare<[string],{
    jobId:string;reference:string;contractHash:string|null;intentHash:string;acceptedInputHash:string;
    state:ServiceGenerationState;attemptCount:number;artifactChecksum:string|null;serviceId:string;scope:string;
  }>(`SELECT g.jobId,g.reference,g.contractHash,g.intentHash,g.acceptedInputHash,g.state,g.attemptCount,g.artifactChecksum,
    o.serviceId,o.scope FROM service_generation_jobs g JOIN service_orders o ON o.reference=g.reference WHERE g.reference=?`).get(reference);
  if(!job)return;
  const attempts=db.prepare<[string],ServiceGenerationAttemptEvidence>(`SELECT id,number,version,correctionId,state,
    contractHash,intentHash,acceptedInputHash,sourceInputHash,observedInputHash,serviceDecisionVersion,
    commercialRevision,startedAt,finishedAt,artifactChecksum,failureCode
    FROM service_generation_attempts WHERE jobId=? ORDER BY number DESC LIMIT 60`).all(job.jobId).reverse();
  const {serviceId,scope,...evidence}=job;
  return {...evidence,objective:{serviceId,scope},attempts};
}

export function verifiedServiceGenerationArtifact(db:Database.Database,input:{
  reference:string;jobId:string;version:number;correctionId:string|null;contractHash:string|null;
  acceptedInputHash:string;artifactChecksum:string;attemptId?:string;
}):boolean{
  const job=db.prepare<[string,string,string|null],{jobId:string}>(`SELECT jobId FROM service_generation_jobs
    WHERE reference=? AND jobId=? AND contractHash IS ?`).get(input.reference,input.jobId,input.contractHash);
  if(!job)return false;
  return !!db.prepare(`SELECT 1 FROM service_generation_attempts WHERE jobId=? AND version=? AND correctionId IS ?
    AND contractHash IS ? AND acceptedInputHash=? AND artifactChecksum=? AND state='verified'
    AND (? IS NULL OR id=?) LIMIT 1`)
    .get(input.jobId,input.version,input.correctionId,input.contractHash,input.acceptedInputHash,input.artifactChecksum,
      input.attemptId??null,input.attemptId??null);
}
