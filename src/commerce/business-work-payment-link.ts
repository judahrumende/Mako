import { createHash } from "node:crypto";
import type { BusinessWorkEvidenceReference } from "./business-work-evidence-binding.js";

// The intent binds an existing checkout to a specific Business operation without
// changing the accepted order or its provider metadata. A digest is not authorization.
export function businessWorkPaymentIntentHash(work: Pick<BusinessWorkEvidenceReference,
  "businessId"|"workKey"|"generation"|"effectId"|"jobId"|"executorId"|"scopeDigest"|"reservationId"|
  "reference"|"provider"|"account"|"operationId"|"intentHash">, checkoutBindingHash:string):string {
  return createHash("sha256").update(JSON.stringify([
    "customer-payment-settlement",1,work.businessId,work.workKey,work.generation,work.effectId,work.jobId,
    work.executorId,work.scopeDigest,work.reservationId,work.reference,work.provider,work.account,
    work.operationId,work.intentHash,checkoutBindingHash,
  ])).digest("hex");
}
