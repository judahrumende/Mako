import { activeCustomerSettlement, customerCheckout } from "./customer-checkout.js";
import { paymentEvidence } from "../payment-evidence.js";
import type { withFinanceDatabase } from "../manual-finance.js";

type Finance = Pick<Parameters<Parameters<typeof withFinanceDatabase>[0]>[1], "orderPayments" | "orderReversals">;
type Terms = { reference: string; amountCents: number; currency: "AUD" | "USD" };

// Interpret the same exact payment terms for read projections and locked release
// checks. A missing or unavailable observation never grants release authority.
export function orderSettlement(terms: Terms, finance: Finance | null | undefined, now = Date.now()) {
  const { reference, amountCents, currency } = terms;
  const checkout = customerCheckout(reference);
  const reversed = !!finance?.orderReversals("chief-of-staff", now).has(reference) ||
    !!checkout && ["refunded", "disputed", "reversed"].includes(checkout.state);
  if (reversed) return { state: "reversed" as const, active: false, reversed: true };
  if (!finance) return { state: "unresolved" as const, active: false, reversed: false };
  if (checkout && checkout.provider !== "bank") {
    const payment = activeCustomerSettlement(reference, now);
    const active = !!payment && payment.reference === reference && payment.provider === checkout.provider &&
      payment.amountCents === amountCents && payment.currency === currency;
    return { state: active ? "active" as const : "unresolved" as const, active, reversed: false };
  }
  if (currency !== "AUD") return { state: "unresolved" as const, active: false, reversed: false };
  return paymentEvidence(finance.orderPayments("chief-of-staff", now), finance.orderReversals("chief-of-staff", now),
    { reference, agent: "chief-of-staff", amountCents, rail: "bank" });
}
