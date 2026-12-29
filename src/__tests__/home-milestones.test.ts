import { describe, expect, it } from "vitest";
import { projectHomeMilestones, projectRecordedHomeMilestoneHistory } from "../commerce/home-milestones.js";

const launch = Date.parse("2026-12-03T01:00:00.000Z"); // 9 am Perth
const now = Date.parse("2026-12-08T02:45:00.000Z"); // 10:45 am Perth

describe("Home cumulative payout milestones", () => {
  it("projects both inclusive deadlines and required daily pace from one complete balance", () => {
    const rows = projectHomeMilestones({ launchAt: launch, now, paidCents: 86_000, complete: true });
    expect(rows).toEqual([
      { targetCents: 100_000, deadline: Date.parse("2026-12-10T01:00:00.000Z"), remainingCents: 14_000,
        progressPercent: 86, requiredDailyCents: 7_300, timeLeftMs: null, complete: true },
      { targetCents: 3_000_000, deadline: Date.parse("2027-01-03T01:00:00.000Z"), remainingCents: 2_914_000,
        progressPercent: 2.8666666666666667, requiredDailyCents: 112_400, timeLeftMs: null, complete: true },
    ]);
  });

  it("does not invent a zero balance or derive bars and gaps from incomplete evidence", () => {
    const rows = projectHomeMilestones({ launchAt: launch, now, paidCents: 86_000, complete: false });
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.remainingCents === null && row.progressPercent === null &&
      row.requiredDailyCents === null && row.timeLeftMs === null && !row.complete)).toBe(true);
  });

  it("uses the inclusive cutoff and switches from daily pace to remaining time in the final day", () => {
    const deadline = Date.parse("2026-12-10T01:00:00.000Z");
    const atCutoff = projectHomeMilestones({ launchAt: launch, now: deadline, paidCents: 86_000, complete: true })[0];
    const oneMillisecondLater = projectHomeMilestones({ launchAt: launch, now: deadline + 1, paidCents: 86_000, complete: true })[0];
    const lastDay = projectHomeMilestones({ launchAt: launch, now: deadline - 1, paidCents: 86_000, complete: true })[0];
    expect(atCutoff.timeLeftMs).toBe(0);
    expect(oneMillisecondLater.timeLeftMs).toBe(0);
    expect(lastDay.requiredDailyCents).toBeNull();
    expect(lastDay.timeLeftMs).toBe(1);
  });

  it("preserves original and later recorded corrected deadline reports without deriving missing history", () => {
    const deadline = Date.parse("2026-12-10T01:00:00.000Z");
    const originalAt = Date.parse("2026-12-10T01:00:00.000Z");
    const correctedEffectiveAt = Date.parse("2026-12-10T00:59:00.000Z");
    const observedAt = Date.parse("2026-12-12T00:00:00.000Z");
    const reports = projectRecordedHomeMilestoneHistory({
      deadline, targetCents: 100_000, launchAt: launch, observedAt,
      reports: [
        { deadline, revision: "original-r1", policyVersion: 2, cause: "original", effectiveAt: originalAt,
          recordedAt: Date.parse("2026-12-10T01:01:00.000Z"), paidAtDeadlineCents: 86_000 },
        { deadline, revision: "correction-r2", policyVersion: 2, cause: "receipt", effectiveAt: correctedEffectiveAt,
          recordedAt: Date.parse("2026-12-11T02:00:00.000Z"), paidAtDeadlineCents: 110_000 },
      ],
    });
    expect(reports?.map(report => [report.revision, report.outcome, report.paidAtDeadlineCents]))
      .toEqual([["original-r1", "missed", 86_000], ["correction-r2", "met", 110_000]]);
    expect(projectRecordedHomeMilestoneHistory({ deadline, targetCents: 100_000, launchAt: launch,
      observedAt, reports: [] })).toBeNull();
  });

  it("rejects a conflicting replay of one recorded report revision", () => {
    const deadline = Date.parse("2026-12-10T01:00:00.000Z");
    const original = { deadline, revision: "original-r1", policyVersion: 2 as const, cause: "original" as const,
      effectiveAt: deadline, recordedAt: deadline + 1, paidAtDeadlineCents: 110_000 };
    expect(projectRecordedHomeMilestoneHistory({ deadline, targetCents: 100_000, launchAt: launch,
      observedAt: deadline + 100, reports: [original, { ...original, paidAtDeadlineCents: 90_000 }] })).toBeNull();
    expect(projectRecordedHomeMilestoneHistory({ deadline, targetCents: 100_000, launchAt: launch,
      observedAt: deadline + 100, reports: [original, { ...original, revision: "original-r2", recordedAt: deadline + 2 }] })).toBeNull();
    expect(projectRecordedHomeMilestoneHistory({ deadline, targetCents: 10_000, launchAt: launch,
      observedAt: deadline + 100, reports: [original] })).toBeNull();
  });
});
