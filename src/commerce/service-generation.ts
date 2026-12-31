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
  contractEvidence:ServiceGenerationContractEvidence;
  approvalEvidence:ServiceGenerationApprovalEvidence;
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
export type ServiceGenerationDeadline={
  deliveryBy?:string;
  turnaroundHours:number;
  startsAfter:"confirmed_payment_and_approved_input";
};
export type ServiceGenerationContractEvidence={
  serviceId:string;scope:string;
  output:{schema:"service-delivery-v1";requiredFields:["filename","mime","content"];verifiedBy:"verifyService"};
  deadline:ServiceGenerationDeadline|null;
  limits:{currency:"AUD"|"USD";acceptedPriceCents:number;maxDeliverables:1;maxInputBytes:number;maxOutputBytes:number;
    proposalCapacityRevision:number|null;proposalMinutes:number|null;providerSpendReservedCents:0};
  executor:{kind:"local-service-catalog";serviceId:string;catalogueRevision:string};
};
export type ServiceGenerationApprovalEvidence={
  serviceApproved:boolean|null;serviceDecisionVersion:number;commercialEnabled:boolean|null;commercialRevision:number|null;
  providerDispatch:"none";providerSpendReservedCents:0;
};
export type ServiceGenerationAttemptEvidence={
  id:string;number:number;version:number;correctionId:string|null;state:ServiceGenerationAttemptState;
  contractHash:string|null;intentHash:string;acceptedInputHash:string;sourceInputHash:string;observedInputHash:string;
  serviceDecisionVersion:number;commercialRevision:number|null;startedAt:number;finishedAt:number|null;
  serviceApproved:boolean|null;approval:ServiceGenerationApprovalEvidence;artifactChecksum:string|null;failureCode:string|null;
  failureReason:string|null;
};
export type ServiceGenerationEvidence={
  jobId:string;reference:string;state:ServiceGenerationState;contractHash:string|null;intentHash:string;
  acceptedInputHash:string;attemptCount:number;artifactChecksum:string|null;objective:{serviceId:string;scope:string};
  contract:ServiceGenerationContractEvidence|null;failureReason:string|null;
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
    artifactChecksum TEXT,failureCode TEXT,failureReason TEXT,contractEvidenceJson TEXT,
    createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL,
    CHECK((state='running')=(claim IS NOT NULL AND leaseUntil IS NOT NULL)))`);
  db.exec(`CREATE TABLE IF NOT EXISTS service_generation_attempts(
    id TEXT PRIMARY KEY,jobId TEXT NOT NULL REFERENCES service_generation_jobs(jobId),number INTEGER NOT NULL,
    version INTEGER NOT NULL,correctionId TEXT,claim TEXT NOT NULL UNIQUE,
    contractHash TEXT,intentHash TEXT NOT NULL,acceptedInputHash TEXT NOT NULL,sourceInputHash TEXT NOT NULL,
    observedInputHash TEXT NOT NULL,serviceDecisionVersion INTEGER NOT NULL,commercialRevision INTEGER,
    state TEXT NOT NULL CHECK(state IN ('running','verified','held','failed','abandoned')),
    serviceApproved INTEGER NOT NULL DEFAULT 0,approvalEvidenceJson TEXT,
    startedAt INTEGER NOT NULL,finishedAt INTEGER,artifactChecksum TEXT,failureCode TEXT,failureReason TEXT,
    UNIQUE(jobId,number))`);
  const jobColumns=db.prepare<[],{name:string}>("PRAGMA table_info(service_generation_jobs)").all();
  if(!jobColumns.some(column=>column.name==="failureReason"))db.exec("ALTER TABLE service_generation_jobs ADD COLUMN failureReason TEXT");
  if(!jobColumns.some(column=>column.name==="contractEvidenceJson"))db.exec("ALTER TABLE service_generation_jobs ADD COLUMN contractEvidenceJson TEXT");
  const attemptColumns=db.prepare<[],{name:string}>("PRAGMA table_info(service_generation_attempts)").all();
  if(!attemptColumns.some(column=>column.name==="serviceApproved"))db.exec("ALTER TABLE service_generation_attempts ADD COLUMN serviceApproved INTEGER NOT NULL DEFAULT 0");
  if(!attemptColumns.some(column=>column.name==="approvalEvidenceJson"))db.exec("ALTER TABLE service_generation_attempts ADD COLUMN approvalEvidenceJson TEXT");
  if(!attemptColumns.some(column=>column.name==="failureReason"))db.exec("ALTER TABLE service_generation_attempts ADD COLUMN failureReason TEXT");
}

const jobIdFor=(reference:string)=>"SJ"+hash(JSON.stringify(["service-generation-v1",reference])).slice(0,24).toUpperCase();

export function claimServiceGeneration(db:Database.Database,context:ServiceGenerationContext,allowVerifiedRetry=false,now=Date.now()):ServiceGenerationClaim{
  ensureServiceGenerationSchema(db);
  const jobId=jobIdFor(context.reference);
  const existing=db.prepare<[string],{
    jobId:string;reference:string;contractHash:string|null;intentHash:string;acceptedInputHash:string;
    state:ServiceGenerationState;attemptCount:number;claim:string|null;leaseUntil:number|null;version:number;
    contractEvidenceJson:string|null;
  }>("SELECT * FROM service_generation_jobs WHERE reference=?").get(context.reference);
  const contractEvidenceJson=JSON.stringify(context.contractEvidence);
  if(existing && (existing.contractHash!==context.contractHash || existing.intentHash!==context.intentHash ||
    existing.acceptedInputHash!==context.sourceInputHash))throw Error("Service generation contract lineage changed.");
  if(existing?.contractEvidenceJson && existing.contractEvidenceJson!==contractEvidenceJson)
    throw Error("Service generation accepted contract evidence changed.");
  if(existing?.state==="running" && (existing.leaseUntil??0)>now)return {status:"busy",jobId:existing.jobId};
  if(existing?.state==="verified" && !allowVerifiedRetry && context.version===existing.version)
    return {status:"verified",jobId:existing.jobId};
  if(existing?.state==="running" && existing.claim){
    db.prepare("UPDATE service_generation_attempts SET state='abandoned',finishedAt=?,failureCode='claim_expired' WHERE jobId=? AND claim=? AND state='running'")
      .run(now,existing.jobId,existing.claim);
  }
  const number=(existing?.attemptCount??0)+1;
  const claim=randomUUID();
  const deadline=now+leaseMs;
  if(existing){
    db.prepare(`UPDATE service_generation_jobs SET state='running',attemptCount=?,claim=?,leaseUntil=?,version=?,
      artifactChecksum=NULL,failureCode=NULL,failureReason=NULL,contractEvidenceJson=COALESCE(contractEvidenceJson,?),updatedAt=? WHERE jobId=?`)
      .run(number,claim,deadline,context.version,contractEvidenceJson,now,existing.jobId);
  }else{
    db.prepare(`INSERT INTO service_generation_jobs(jobId,reference,contractHash,intentHash,acceptedInputHash,
      state,attemptCount,claim,leaseUntil,version,contractEvidenceJson,createdAt,updatedAt)
      VALUES(?,?,?,?,?,'running',1,?,?,?,?,?,?)`)
      .run(jobId,context.reference,context.contractHash,context.intentHash,context.sourceInputHash,claim,deadline,
        context.version,contractEvidenceJson,now,now);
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
    acceptedInputHash,sourceInputHash,observedInputHash,serviceDecisionVersion,commercialRevision,serviceApproved,
    approvalEvidenceJson,state,startedAt)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'running',?)`)
    .run(activeAttemptId,activeJobId,number,context.version,context.correctionId,claim,context.contractHash,
      context.intentHash,context.acceptedInputHash,context.sourceInputHash,context.observedInputHash,
      context.serviceDecisionVersion,context.commercialRevision,context.approvalEvidence.serviceApproved===true?1:0,
      JSON.stringify(context.approvalEvidence),now);
  return {status:"claimed",jobId:activeJobId,claim,attemptId:activeAttemptId,number};
}

export function finishServiceGeneration(db:Database.Database,jobId:string,claim:string,
  state:Exclude<ServiceGenerationState,"running">,artifactChecksum:string|null,failureCode:string|null,
  failureReason:string|null=null,now=Date.now(),
  attemptStateOverride?:Exclude<ServiceGenerationAttemptState,"running">){
  const attemptState=attemptStateOverride??(state==="needs_review"?"failed":state);
  const attempt=db.prepare("UPDATE service_generation_attempts SET state=?,finishedAt=?,artifactChecksum=?,failureCode=?,failureReason=? WHERE jobId=? AND claim=? AND state='running'")
    .run(attemptState,now,artifactChecksum,failureCode,failureReason,jobId,claim);
  const job=db.prepare("UPDATE service_generation_jobs SET state=?,claim=NULL,leaseUntil=NULL,artifactChecksum=?,failureCode=?,failureReason=?,updatedAt=? WHERE jobId=? AND claim=? AND state='running'")
    .run(state,artifactChecksum,failureCode,failureReason,now,jobId,claim);
  if(attempt.changes!==1 || job.changes!==1)throw Error("Service generation claim lost.");
}

export function serviceGenerationForOrder(db:Database.Database,reference:string):ServiceGenerationEvidence|undefined{
  const table=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_generation_jobs'").get();
  if(!table)return;
  const job=db.prepare<[string],{
    jobId:string;reference:string;contractHash:string|null;intentHash:string;acceptedInputHash:string;
    state:ServiceGenerationState;attemptCount:number;artifactChecksum:string|null;serviceId:string;scope:string;
    failureReason:string|null;contractEvidenceJson:string|null;
  }>(`SELECT g.jobId,g.reference,g.contractHash,g.intentHash,g.acceptedInputHash,g.state,g.attemptCount,g.artifactChecksum,
    g.failureReason,g.contractEvidenceJson,
    o.serviceId,o.scope FROM service_generation_jobs g JOIN service_orders o ON o.reference=g.reference WHERE g.reference=?`).get(reference);
  if(!job)return;
  const attempts=db.prepare<[string],Omit<ServiceGenerationAttemptEvidence,"serviceApproved"|"approval"> &
    {serviceApproved:number;approvalEvidenceJson:string|null}>(`SELECT id,number,version,correctionId,state,
    contractHash,intentHash,acceptedInputHash,sourceInputHash,observedInputHash,serviceDecisionVersion,
    commercialRevision,serviceApproved,approvalEvidenceJson,startedAt,finishedAt,artifactChecksum,failureCode,failureReason
    FROM service_generation_attempts WHERE jobId=? ORDER BY number DESC LIMIT 60`).all(job.jobId).reverse();
  const {serviceId,scope,...evidence}=job;
  return {...evidence,contract:job.contractEvidenceJson?JSON.parse(job.contractEvidenceJson) as ServiceGenerationContractEvidence:null,
    objective:{serviceId,scope},attempts:attempts.map(attempt=>({
      ...attempt,serviceApproved:attempt.approvalEvidenceJson?!!attempt.serviceApproved:null,
      approval:attempt.approvalEvidenceJson?JSON.parse(attempt.approvalEvidenceJson) as ServiceGenerationApprovalEvidence:{
        serviceApproved:null,serviceDecisionVersion:attempt.serviceDecisionVersion,
        commercialEnabled:null,commercialRevision:attempt.commercialRevision,providerDispatch:"none",providerSpendReservedCents:0,
      },
    }))};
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
