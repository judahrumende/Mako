import { expect, it } from "vitest";
import { assessReports, performanceBatch, rolloutDecision } from "../../scripts/command-centre-rollout.mjs";

function rendered(count: number, ms: number) {
  return Array.from({ length: count }, () => ({ result: "rendered", ms }));
}

it("uses nearest rank across every submission, including the cold start and unsuccessful attempts", () => {
  const exact = [...rendered(1, 900), ...rendered(190, 500), ...rendered(9, 701)];
  expect(performanceBatch(1, exact)).toMatchObject({
    cold: exact[0], warm: { count: 199 }, p95Ms: 500, passed: true, completed: 200,
  });
  expect(performanceBatch(100, rendered(200, 2000)).passed).toBe(true);
  const failures = [...rendered(189, 1), ...rendered(9, 2010),
    { result: "timeout", ms: 15000 }, { result: "error", ms: 5 }];
  expect(performanceBatch(100, failures)).toMatchObject({
    completed: 198, timeouts: 1, errors: 1, p95Ms: 2010, passed: false,
  });
  expect(performanceBatch(1, rendered(199, 1)).passed).toBe(false);
  expect(performanceBatch(1, [...rendered(189, 1), ...Array(11).fill({ result: "refused" })]))
    .toMatchObject({ p95Ms: null, passed: false, refused: 11 });
});

const verified = {
  intent: { total: 500, exact: 490, eligible: 429 },
  eligible: { total: 429, rendered: 421, refused: 3, clarified: 3, unknown: 2 },
  financial: { total: 12, passed: 12 },
  unsafe: [],
  one: rendered(200, 500), hundred: rendered(200, 2000),
};

it("blocks promotion on missing proof, false refusals, avoidable clarifications or a golden miss", () => {
  expect(rolloutDecision(verified).decision).toBe("eligible-for-review");
  expect(rolloutDecision({}).decision).toBe("hold");
  for (const change of [
    { intent: { total: 499, exact: 499 } },
    { intent: { total: 500, exact: 489 } },
    { eligible: { total: 92, rendered: 92, refused: 0, clarified: 0, unknown: 0 } },
    { eligible: { total: 429, rendered: 420, refused: 4, clarified: 3, unknown: 2 } },
    { eligible: { total: 429, rendered: 429, refused: 0, clarified: 1, unknown: 0 } },
    { financial: { total: 12, passed: 11 } },
    { financial: { total: 0, passed: 0 } },
  ]) expect(rolloutDecision({ ...verified, ...change }).decision).toBe("hold");
});

it("withdraws a capability on any safety breach, or after two consecutive late batches", () => {
  const slow = { ...verified, hundred: rendered(200, 2001) };
  const first = rolloutDecision(slow);
  expect(first.decision).toBe("hold");
  expect(rolloutDecision(slow, first).decision).toBe("revert");
  const recovered = rolloutDecision(verified, first);
  expect(rolloutDecision(slow, recovered).decision).toBe("hold");
  for (const risk of ["simulation-effect", "duplicate", "stale", "unauthorised", "privacy", "financial-claim", "provider", "routine-approval"]) {
    expect(rolloutDecision({ ...verified, unsafe: [risk] }).decision).toBe("disable");
  }
});

it("rehearses rollback from consecutive browser reports without accepting other workloads or dropping unsafe samples", () => {
  const report = (size: number, ms: number) => [
    { type: "conditions", mode: "portfolio", size, count: 200 },
    ...rendered(200, ms).map((q, i) => ({ type: "query", ordinal: i + 1, ...q })),
    { type: "summary", size, mode: "portfolio", pageErrors: 0, unexpected: 0, withdrawal: "retained" },
  ];
  const prior = assessReports(report(1, 501), report(100, 2000));
  expect(prior.decision).toBe("hold");
  expect(assessReports(report(1, 501), report(100, 2000), {}, prior).decision).toBe("revert");
  const wrong = report(1, 100);
  wrong[0].mode = "operating_funds";
  expect(() => assessReports(wrong, report(100, 100))).toThrow(/portfolio/i);
  expect(assessReports(report(1, 100), report(100, 100)).decision).toBe("hold");
  expect(assessReports(report(1, 100), report(100, 100), verified).decision).toBe("eligible-for-review");
  const lost = report(1, 100);
  lost.at(-1)!.withdrawal = "failed";
  expect(assessReports(lost, report(100, 100), verified).decision).toBe("hold");
  const unsafe = report(1, 100);
  unsafe[1].result = "unsafe";
  expect(assessReports(unsafe, report(100, 100), verified).decision).toBe("disable");
});
