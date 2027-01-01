import { businessWorkPaymentIntentHash } from "../../commerce/business-work-payment-link.js";
import { operationStore } from "../../commerce/commercial-store.js";
import { createBusinessWorkEvidenceStore, type BusinessWorkEvidenceReference } from "../../commerce/business-work-evidence-binding.js";

export function seedPaymentReference(evidenceReference: BusinessWorkEvidenceReference, bindingHash: string) {
  operationStore(true, db => {
    createBusinessWorkEvidenceStore(db);
    db.prepare("INSERT INTO business_work_payment_links(effectId,paymentIntentHash,provider,account,paymentId) VALUES(?,?,?,?,?)")
      .run(evidenceReference.effectId, businessWorkPaymentIntentHash(evidenceReference, bindingHash),
        evidenceReference.provider, evidenceReference.account, evidenceReference.operationId);
    db.prepare(`INSERT INTO business_work_evidence_references
      (version,status,outcome_id,effect_id,generation,job_id,work_key,business_id,reference,operation_id,
       reservation_id,provider,account,executor_id,intent_hash,scope_digest,quality_digest,evidence_digest)
      VALUES (@version,@status,@outcomeId,@effectId,@generation,@jobId,@workKey,@businessId,@reference,@operationId,
        @reservationId,@provider,@account,@executorId,@intentHash,@scopeDigest,@qualityDigest,@evidenceDigest)`).run(evidenceReference);
  });
}
