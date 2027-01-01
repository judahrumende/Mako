import { createHash } from "node:crypto";
import { customerCheckout, customerVerificationMaxAge } from "./customer-checkout.js";
import { readCustomerPaymentLedger, type CustomerPayment } from "./customer-payment-ledger.js";
import { isDeepStrictEqual } from "node:util";
import { operationStore } from "./commercial-store.js";
import { readStoredBusinessWorkReference, type BusinessWorkEvidenceReference } from "./business-work-evidence-binding.js";

export type BusinessWorkPaymentOperation = {
  type: "customer-payment-settlement";
  operationId: string;
  provider: string;
  account: string;
};

export type BusinessWorkPaymentEvidence =
  | { status: "ledger-record"; state: "settled" | "reversed" | "refunded" | "disputed"; operationId: string;
      provider: string; account: string; payment: CustomerPayment }
  | { status: "rejected"; reason: "mismatch" | "ambiguous" | "test" | "partial" | "inaccessible" };

const reject=(reason:Extract<BusinessWorkPaymentEvidence,{status:"rejected"}>["reason"]):BusinessWorkPaymentEvidence=>({status:"rejected",reason});

// The intent binds an existing checkout to a specific Business operation without
// changing the accepted order or its provider metadata. A digest is not authorization.
export function businessWorkPaymentIntentHash(work: Pick<BusinessWorkEvidenceReference,
  "businessId"|"workKey"|"generation"|"effectId"|"jobId"|"executorId"|"scopeDigest"|"reservationId"|
  "reference"|"provider"|"account"|"operationId">, checkoutBindingHash:string):string {
  return createHash("sha256").update(JSON.stringify([
    "customer-payment-settlement",1,work.businessId,work.workKey,work.generation,work.effectId,work.jobId,
    work.executorId,work.scopeDigest,work.reservationId,work.reference,work.provider,work.account,
    work.operationId,checkoutBindingHash,
  ])).digest("hex");
}

export function readBusinessWorkPaymentEvidence(
  now:number,
  reference:BusinessWorkEvidenceReference,
  operation:BusinessWorkPaymentOperation,
):BusinessWorkPaymentEvidence {
  if(!Number.isSafeInteger(now) || now<=0 || operation.type!=="customer-payment-settlement" || operation.operationId!==reference.operationId ||
    operation.provider!==reference.provider || operation.account!==reference.account)return reject("mismatch");

  let checkout:ReturnType<typeof customerCheckout>;
  let ledger:ReturnType<typeof readCustomerPaymentLedger>;
  try {
    const saved=operationStore(false,db=>readStoredBusinessWorkReference(db,reference.outcomeId));
    if(!saved)return reject("inaccessible");
    if(!isDeepStrictEqual(saved,reference))return reject("mismatch");
    checkout=customerCheckout(reference.reference);
    if(!checkout)return reject("inaccessible");
    if(checkout.mode==="test")return reject("test");
    if(checkout.mode!=="live" || checkout.reference!==reference.reference || checkout.provider!==operation.provider ||
      checkout.sellerAccount!==operation.account || !checkout.paymentId || checkout.paymentId!==operation.operationId)
      return reject("mismatch");
    if(checkout.binding.reference!==reference.reference ||
      createHash("sha256").update(JSON.stringify(checkout.binding)).digest("hex")!==checkout.bindingHash)
      return reject("mismatch");
    if(businessWorkPaymentIntentHash(saved,checkout.bindingHash)!==saved.intentHash)return reject("mismatch");
    // A reference-filtered lookup misses duplicate payment identities on other orders.
    ledger=readCustomerPaymentLedger(now);
  } catch {
    return reject("inaccessible");
  }

  const records=ledger.payments.filter(payment=>payment.reference===reference.reference);
  if(records.length>1)return reject("ambiguous");
  if(records.length===0)return reject(ledger.review.some(item=>item.reference===reference.reference)?"partial":"inaccessible");

  const payment=records[0]!;
  const review=ledger.review.filter(item=>item.reference===reference.reference);
  if(payment.state==="held" || payment.state==="partial")return reject("partial");
  if(review.length && !(payment.state==="disputed" && review.length===1 &&
    review[0].reason==="Payment requires verification or release."))return reject("ambiguous");
  if(payment.provider!==operation.provider || payment.paymentId!==operation.operationId ||
    payment.business!==checkout.binding.business || payment.sellerAbn!==checkout.binding.seller.abn ||
    payment.currency!==checkout.binding.currency || payment.amountCents!==checkout.binding.amountCents)return reject("mismatch");
  if(payment.state==="test")return reject("test");
  if(payment.state==="settled" && (checkout.state!=="settled" || !checkout.balanceId ||
    !Number.isSafeInteger(checkout.verifiedAt) || checkout.verifiedAt===null || checkout.verifiedAt>now ||
    now-checkout.verifiedAt>customerVerificationMaxAge || payment.refundedCents!==0 ||
    payment.reversedCents!==0 || payment.netCents!==payment.amountCents))return reject("partial");
  if(payment.state!=="settled" && payment.state!=="reversed" && payment.state!=="refunded" && payment.state!=="disputed")
    return reject("partial");
  return {status:"ledger-record",state:payment.state,operationId:operation.operationId,provider:operation.provider,
    account:operation.account,payment};
}
