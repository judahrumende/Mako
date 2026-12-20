import { expect, it } from "vitest";
import { practiceOrder } from "../commerce/practice-order.js";

const invoice = ["enquire", "quote", "accept", "invoice"];
const paid = [...invoice, "settle"];
const full = [...paid, "deliver", "approve", "payout"];

it("replays fictional orders independently and requires separate payout evidence", () => {
  expect(practiceOrder([])).toMatchObject({ stage: "start", revenueCents: 0, profitCents: 0, payoutCents: 0, report: null });
  expect(practiceOrder(paid)).toMatchObject({ revenueCents: 29900, costCents: 1000, profitCents: 28900, payoutCents: 0, report: null });
  const approved = practiceOrder(full.slice(0, -1));
  expect(approved.report).toContain("BOX  5.00 → 5.75");
  expect(approved.report).not.toContain("TAPE");
  expect(approved.payoutCents).toBe(0);
  expect(practiceOrder(full)).toEqual({ ...approved, stage: "payout", payoutCents: 28900 });
  expect(practiceOrder(invoice).revenueCents).toBe(0);
});

it("rejects mismatches without blocking a later match and credits duplicate evidence only once", () => {
  const rejected = [...invoice, "wrong", "short"];
  expect(practiceOrder(rejected)).toEqual(practiceOrder(invoice));
  expect(() => practiceOrder([...rejected, "deliver"])).toThrow();
  expect(practiceOrder([...rejected, "settle", "duplicate"])).toEqual(practiceOrder(paid));
  expect(practiceOrder([...full, "duplicate"])).toEqual(practiceOrder(full));
});

it("revokes revenue, report and payout progress at every paid stage while retaining costs", () => {
  for (let i = paid.length; i <= full.length; i++) {
    const reversed = [...full.slice(0, i), "reverse"];
    expect(practiceOrder(reversed)).toMatchObject({ stage: "reverse", revenueCents: 0, profitCents: -1000,
      costCents: 1000, report: null, payoutCents: 0 });
    expect(() => practiceOrder([...reversed, full[i] ?? "duplicate"])).toThrow();
  }
});

it("rejects skipped, repeated and out-of-place events", () => {
  for (const events of [["quote"], [...invoice, "reverse"], [...invoice, "duplicate"], [...paid, "wrong"],
    [...invoice, "short", "short"], [...paid, "settle"], [...paid, "payout"], [...full, "payout"], ["unknown"]]) {
    expect(() => practiceOrder(events)).toThrow();
  }
});
