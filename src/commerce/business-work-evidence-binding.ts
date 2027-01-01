import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { BusinessEffectBinding, WorkClaim } from "./work-claims.js";
import { capabilityScopeDigest, type CapabilityScope } from "./agent-capabilities.js";
import type { Job } from "../state/jobs.js";

type JobEvidence = Pick<Job,"id"|"state"|"output"|"capabilityScopeJson"|"executionOrigin">;
type EffectEvidence = {effectId:string;generation:number;state:"unknown"|"confirmed"|"not-dispatched";receipt:string|null};
type BoundEffect = BusinessEffectBinding & {effectId:string};
export type BusinessWorkReceiptBindingInput = {
  agentId:string;
  claim:WorkClaim;
  scope:CapabilityScope;
  job:JobEvidence;
  effect:EffectEvidence;
  binding:BoundEffect;
};

/**
 * Identity-only link between accepted work and a confirmed operation receipt.
 * It carries no settlement, reversal, revenue or cost facts, so it cannot be
 * recorded as a VerifiedCapabilityOutcome.
 */
export type BusinessWorkEvidenceReference = {
  version:1;
  status:"unverified-evidence-reference";
  outcomeId:string;
  effectId:string;
  generation:number;
  jobId:string;
  workKey:string;
  businessId:string;
  reference:string;
  operationId:string;
  reservationId:string|null;
  provider:string;
  account:string;
  executorId:string;
  intentHash:string;
  scopeDigest:string;
  qualityDigest:string;
  evidenceDigest:string;
};

const sha256=(value:string)=>createHash("sha256").update(value).digest("hex");
const canonicalId=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const validIdentity=(value:unknown):value is string=>typeof value==="string"&&canonicalId.test(value);

export function bindBusinessWorkReceipt(input:BusinessWorkReceiptBindingInput):BusinessWorkEvidenceReference|undefined {
  const {agentId,claim,scope,job,effect,binding}=input;
  if(!validIdentity(agentId)||!validIdentity(claim.claimant)||claim.claimant!==agentId||claim.state!=="completed"||
    !validIdentity(claim.jobId)||claim.jobId!==job.id||!validIdentity(claim.key)||!validIdentity(claim.businessId)||
    !validIdentity(claim.effectId)||!Number.isSafeInteger(claim.generation)||claim.generation<=0||
    claim.output===null||claim.output!==job.output||job.state!=="succeeded"||job.executionOrigin!=="live"||
    !job.output?.trim()||!job.capabilityScopeJson||effect.state!=="confirmed"||effect.effectId!==claim.effectId||
    effect.generation!==claim.generation||binding.effectId!==claim.effectId||binding.executorId!==agentId||
    typeof binding.intentHash!=="string"||!/^[a-f0-9]{64}$/.test(binding.intentHash)||!validIdentity(binding.provider)||binding.provider==="fixture"||
    !validIdentity(binding.account)||!validIdentity(binding.operationId)||
    (binding.reservationId!==null&&!validIdentity(binding.reservationId))||!effect.receipt)return;
  if(scope.agentId!==agentId||scope.businessId!==claim.businessId||scope.task!==`${claim.subject.kind}:${claim.action}`||
    scope.dataRevision!==claim.revision||scope.route!=="business-work")return;
  let scopeDigest:string;
  let receipt:unknown;
  try {
    const pinnedScope=JSON.parse(job.capabilityScopeJson) as CapabilityScope;
    receipt=JSON.parse(effect.receipt) as unknown;
    scopeDigest=capabilityScopeDigest(scope);
    if(capabilityScopeDigest(pinnedScope)!==scopeDigest)return;
  } catch { return; }
  if(!receipt||typeof receipt!=="object"||Array.isArray(receipt))return;
  const data=receipt as Record<string,unknown>;
  const qualityDigest=sha256(job.output);
  // Every identity the receipt must carry, matched exactly against the recorded claim, effect, binding and pinned scope.
  if(data.version!==1||data.origin!=="live"||data.agentId!==agentId||data.businessId!==claim.businessId||
    data.workKey!==claim.key||data.effectId!==claim.effectId||data.generation!==claim.generation||data.jobId!==job.id||
    !validIdentity(data.reference)||data.operationId!==binding.operationId||data.reservationId!==binding.reservationId||
    data.provider!==binding.provider||data.account!==binding.account||data.executorId!==binding.executorId||
    data.intentHash!==binding.intentHash||data.scopeDigest!==scopeDigest||data.qualityDigest!==qualityDigest)return;
  const identity={businessId:claim.businessId,workKey:claim.key,effectId:claim.effectId,generation:claim.generation,
    jobId:job.id,reference:data.reference,operationId:binding.operationId,reservationId:binding.reservationId,
    provider:binding.provider,account:binding.account,executorId:binding.executorId,intentHash:binding.intentHash,
    scopeDigest,qualityDigest};
  return {version:1,status:"unverified-evidence-reference",outcomeId:`${claim.effectId}:${claim.generation}`,effectId:claim.effectId,
    generation:claim.generation,jobId:job.id,workKey:claim.key,businessId:claim.businessId,reference:data.reference,
    operationId:binding.operationId,reservationId:binding.reservationId,provider:binding.provider,account:binding.account,
    executorId:agentId,intentHash:binding.intentHash,scopeDigest,qualityDigest,
    evidenceDigest:sha256(JSON.stringify({receipt,identity}))};
}

type StoredRow = {
  version:number;
  status:string;
  outcome_id:string;
  effect_id:string;
  generation:number;
  job_id:string;
  work_key:string;
  business_id:string;
  reference:string;
  operation_id:string;
  reservation_id:string|null;
  provider:string;
  account:string;
  executor_id:string;
  intent_hash:string;
  scope_digest:string;
  quality_digest:string;
  evidence_digest:string;
};

const digest=/^[a-f0-9]{64}$/;

function parseReference(value:unknown):BusinessWorkEvidenceReference|undefined {
  if(!value||typeof value!=="object")return;
  const row=value as Partial<StoredRow>;
  if(row.version!==1||row.status!=="unverified-evidence-reference"||
    typeof row.outcome_id!=="string"||typeof row.effect_id!=="string"||!validIdentity(row.effect_id)||
    typeof row.generation!=="number"||!Number.isSafeInteger(row.generation)||row.generation<=0||row.outcome_id!==`${row.effect_id}:${row.generation}`||
    typeof row.job_id!=="string"||!validIdentity(row.job_id)||typeof row.work_key!=="string"||!validIdentity(row.work_key)||
    typeof row.business_id!=="string"||!validIdentity(row.business_id)||typeof row.reference!=="string"||!validIdentity(row.reference)||
    typeof row.operation_id!=="string"||!validIdentity(row.operation_id)||
    (row.reservation_id!==null&&(typeof row.reservation_id!=="string"||!validIdentity(row.reservation_id)))||
    typeof row.provider!=="string"||!validIdentity(row.provider)||row.provider==="fixture"||
    typeof row.account!=="string"||!validIdentity(row.account)||typeof row.executor_id!=="string"||!validIdentity(row.executor_id)||
    typeof row.intent_hash!=="string"||!digest.test(row.intent_hash)||typeof row.scope_digest!=="string"||!digest.test(row.scope_digest)||
    typeof row.quality_digest!=="string"||!digest.test(row.quality_digest)||typeof row.evidence_digest!=="string"||!digest.test(row.evidence_digest))return;
  return {version:1,status:"unverified-evidence-reference",outcomeId:row.outcome_id,effectId:row.effect_id,
    generation:row.generation,jobId:row.job_id,workKey:row.work_key,businessId:row.business_id,reference:row.reference,
    operationId:row.operation_id,reservationId:row.reservation_id!,provider:row.provider,account:row.account,
    executorId:row.executor_id,intentHash:row.intent_hash,scopeDigest:row.scope_digest,qualityDigest:row.quality_digest,
    evidenceDigest:row.evidence_digest};
}

const selectReference=`SELECT version,status,outcome_id,effect_id,generation,job_id,work_key,business_id,reference,
  operation_id,reservation_id,provider,account,executor_id,intent_hash,scope_digest,quality_digest,evidence_digest
  FROM business_work_evidence_references`;

export function readStoredBusinessWorkReference(db:Database.Database,outcomeId:string) {
  return parseReference(db.prepare(`${selectReference} WHERE outcome_id=?`).get(outcomeId));
}

export function createBusinessWorkEvidenceStore(db:Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS business_work_evidence_references (
    version INTEGER NOT NULL CHECK(version=1),
    status TEXT NOT NULL CHECK(status='unverified-evidence-reference'),
    outcome_id TEXT PRIMARY KEY,
    effect_id TEXT NOT NULL UNIQUE,
    generation INTEGER NOT NULL CHECK(generation>0),
    job_id TEXT NOT NULL,
    work_key TEXT NOT NULL,
    business_id TEXT NOT NULL,
    reference TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    reservation_id TEXT,
    provider TEXT NOT NULL CHECK(provider<>'fixture'),
    account TEXT NOT NULL,
    executor_id TEXT NOT NULL,
    intent_hash TEXT NOT NULL,
    scope_digest TEXT NOT NULL,
    quality_digest TEXT NOT NULL,
    evidence_digest TEXT NOT NULL,
    UNIQUE(provider,account,operation_id),
    UNIQUE(provider,account,reference)
  )`);

  const conflictingRows=db.prepare(`${selectReference} WHERE effect_id=? OR
    (provider=? AND account=? AND operation_id=?) OR (provider=? AND account=? AND reference=?)`);
  const insert=db.prepare(`INSERT INTO business_work_evidence_references (
    version,status,outcome_id,effect_id,generation,job_id,work_key,business_id,reference,operation_id,reservation_id,
    provider,account,executor_id,intent_hash,scope_digest,quality_digest,evidence_digest
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  return {
    record(input:BusinessWorkReceiptBindingInput):BusinessWorkEvidenceReference|undefined {
      const reference=bindBusinessWorkReceipt(input);
      if(!reference)return;
      return db.transaction(()=>{
        const conflicts=conflictingRows.all(reference.effectId,reference.provider,reference.account,reference.operationId,
          reference.provider,reference.account,reference.reference) as StoredRow[];
        if(conflicts.length) {
          if(conflicts.length!==1)return;
          const existing=parseReference(conflicts[0]);
          if(existing?.outcomeId===reference.outcomeId&&existing.evidenceDigest===reference.evidenceDigest&&
            JSON.stringify(existing)===JSON.stringify(reference))return existing;
          return;
        }
        insert.run(reference.version,reference.status,reference.outcomeId,reference.effectId,reference.generation,
          reference.jobId,reference.workKey,reference.businessId,reference.reference,reference.operationId,
          reference.reservationId,reference.provider,reference.account,reference.executorId,reference.intentHash,
          reference.scopeDigest,reference.qualityDigest,reference.evidenceDigest);
        return reference;
      }).immediate();
    },
    get(outcomeId:string):BusinessWorkEvidenceReference|undefined {
      return readStoredBusinessWorkReference(db,outcomeId);
    },
  };
}
