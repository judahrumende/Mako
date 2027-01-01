import { createHash } from "node:crypto";
import { customerCheckout, customerVerificationMaxAge } from "./customer-checkout.js";
import { readCustomerPaymentLedger, type CustomerPayment } from "./customer-payment-ledger.js";
import type { BusinessWorkEvidenceReference } from "./business-work-evidence-binding.js";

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
    checkout=customerCheckout(reference.reference);
    if(!checkout)return reject("inaccessible");
    if(checkout.mode==="test")return reject("test");
    if(checkout.mode!=="live" || checkout.reference!==reference.reference || checkout.provider!==operation.provider ||
      checkout.sellerAccount!==operation.account || !checkout.paymentId || checkout.paymentId!==operation.operationId)
      return reject("mismatch");
    if(checkout.binding.reference!==reference.reference ||
      createHash("sha256").update(JSON.stringify(checkout.binding)).digest("hex")!==checkout.bindingHash)
      return reject("mismatch");
    // The checkout's business display name is not a Business identity. Legacy
    // checkouts have no authenticated work link and cannot supply this proof.
    const link:unknown = "businessWork" in checkout.binding ? checkout.binding.businessWork : null;
    if(!link || typeof link!=="object" || Array.isArray(link))return reject("mismatch");
    const stored=link as Record<string,unknown>;
    if(stored.version!==1 || stored.type!==operation.type || stored.operationId!==operation.operationId ||
      stored.businessId!==reference.businessId || stored.workKey!==reference.workKey ||
      stored.generation!==reference.generation || stored.effectId!==reference.effectId ||
      stored.jobId!==reference.jobId || stored.executorId!==reference.executorId ||
      stored.scopeDigest!==reference.scopeDigest || stored.intentHash!==reference.intentHash ||
      stored.reservationId!==reference.reservationId)return reject("mismatch");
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
