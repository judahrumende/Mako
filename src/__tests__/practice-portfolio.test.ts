import { describe, expect, it } from "vitest";
import { judgePractice, practiceOpportunities, practicePortfolio, screenPractice } from "../commerce/practice-portfolio.js";

describe("fictional portfolio", () => {
  it("screens distinct markets and compares two challenged requests within one allowance", () => {
    const result = practicePortfolio();
    expect(result.counts).toEqual([100, 20, 10, 5]);
    expect(result.cases).toHaveLength(2);
    expect(result.business).toBe("Supplier price audit");
    expect(result.allocatedCents).toBe(600);
    expect(result.reserveCents).toBe(1000);
    expect(practicePortfolio()).toEqual(result);
    const input = practiceOpportunities();
    expect(screenPractice([...input, input[0]].reverse())).toEqual(screenPractice(input));
  });

  it("changes the outcome when evidence is disputed, and declines unsupported requests", () => {
    const input = practiceOpportunities();
    const { cases } = practicePortfolio();
    input[0].evidence = "disputed";
    expect(judgePractice(input, cases).cases[0].name).toBe("Stock gap report");
    input[1].enquiries = 0;
    expect(judgePractice(input, cases).allocatedCents).toBe(0);
  });

  it("requires free evidence, an answer and a valid amount without using the reserve", () => {
    const [offer] = practiceOpportunities();
    const [hearing] = practicePortfolio().cases;
    expect(judgePractice([offer], [{ ...hearing, response: "" }]).cases).toEqual([]);
    for (const change of [{ sampleCostCents: 1 }, { requestCents: 1001 }, { requestCents: NaN },
      { permitted: false }, { reachable: false }, { deliverable: false }]) {
      expect(judgePractice([{ ...offer, ...change }], [hearing]).allocatedCents).toBe(0);
    }
  });
});
