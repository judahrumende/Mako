import { describe, expect, it } from "vitest";
import { paymentEvidence, type ActivePayment } from "../payment-evidence.js";

const payment: ActivePayment = {
  reference: "SV1", agent: "chief-of-staff", amountCents: 4900, rail: "bank",
  receivedAt: 1, feeCents: 0
};
const terms = { reference: "SV1", agent: "chief-of-staff", amountCents: 4900, rail: "bank" as const };

describe("order payment evidence", () => {
  it("requires the exact reference, agent, amount and rail", () => {
    for (const change of [{reference:"SV2"}, {agent:"other"}, {amountCents:4899}, {rail:"card" as const}])
      expect(paymentEvidence([{...payment, ...change}], new Set(), terms)).toMatchObject({active:false, state:"missing"});
    expect(paymentEvidence([payment], new Set(), terms)).toMatchObject({active:true, state:"active"});
  });
  it("distinguishes reversal from missing and unavailable evidence", () => {
    expect(paymentEvidence([payment], new Set(["SV1"]), terms)).toMatchObject({active:false, state:"reversed"});
    expect(paymentEvidence([], new Set(), terms)).toMatchObject({active:false, state:"missing"});
    expect(paymentEvidence(null, null, terms)).toMatchObject({active:false, state:"unresolved"});
  });
});
