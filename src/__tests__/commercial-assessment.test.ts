import { expect, it } from "vitest";
import { assessCommercialEvidence, commercialAssessment } from "../commerce/commercial-assessment.js";

const day = 86_400_000;
const now = 100 * day;
const sale = (n: number) => ({
  reference: `sale-${n}`, organization: `org-${n}`, at: 60 * day,
  source: "live" as const, independence: `buyer-${n}`, agreement: `quote-${n}`,
  settlement: `bank-${n}`, delivery: `delivery-${n}`, acceptance: `acceptance-${n}`,
  reversed: false, contributionCents: 100,
});
const evidence = () => ({
  sales: [...Array.from({ length: 10 }, (_, i) => sale(i)), { ...sale(0), reference: "repeat", at: 61 * day }],
  days: Array.from({ length: 30 }, (_, i) => ({
    at: (70 + i) * day, source: "live" as const, continuous: true,
    intervention: false, commitmentsMet: true, profitCents: 100,
  })),
  supervisedReady: true,
});

it("assesses selling, unattended operation and expansion independently", () => {
  const result = assessCommercialEvidence(evidence(), now);
  expect(result.decisions).toMatchObject({ supervised: "go", unattended: "go", expansion: "go" });
  expect(result.reviews).toMatchObject({ firstSale: true, threeBuyer: true, tenBuyer: true });
});

it("rejects simulated evidence, duplicate buyers, reversals, missing costs and intervention", () => {
  const data = evidence();
  data.sales = data.sales.map(s => ({ ...s, organization: "same", reversed: true }));
  data.days[29]!.intervention = true;
  data.days[28]!.profitCents = null as unknown as number;
  const result = assessCommercialEvidence(data, now);
  expect(result.decisions).toMatchObject({ supervised: "go", unattended: "no-go", expansion: "no-go" });
  expect(result.reviews.firstSale).toBe(false);
  const fixture = evidence();
  const simulated = { ...fixture, sales: fixture.sales.map(s => ({ ...s, source: "fixture" as const })),
    days: fixture.days.map(d => ({ ...d, source: "fixture" as const })) };
  expect(assessCommercialEvidence(simulated, now).decisions).toMatchObject({ unattended: "no-go", expansion: "no-go" });
  expect(assessCommercialEvidence(simulated, now).reviews.firstSale).toBe(false);
});

it("uses the service entry point with a disposable trusted evidence adapter", () => {
  const fixture = evidence();
  const result = commercialAssessment(true, now, () => ({ ...fixture, recordedAcceptedOrders: 11 }));
  expect(result.decisions).toEqual({ supervised: "go", unattended: "go", expansion: "go" });
  const reversed = { ...fixture, sales: fixture.sales.map(s => ({ ...s, reversed: true })) };
  expect(commercialAssessment(true, now, () => ({ ...reversed, recordedAcceptedOrders: 11 })).decisions)
    .toEqual({ supervised: "go", unattended: "no-go", expansion: "no-go" });
  expect(commercialAssessment(true, now, () => { throw new Error("unavailable"); }).decisions)
    .toEqual({ supervised: "no-go", unattended: "no-go", expansion: "no-go" });
});
