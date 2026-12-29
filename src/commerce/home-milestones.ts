import { launchDeadline } from "./owner-clock.js";

const dayMs = 86_400_000;
const targets = [100_000, 3_000_000] as const;

export interface HomeMilestone {
  targetCents: number;
  deadline: number;
  remainingCents: number | null;
  progressPercent: number | null;
  requiredDailyCents: number | null;
  timeLeftMs: number | null;
  complete: boolean;
}

export interface RecordedHomeMilestoneReport {
  deadline: number;
  revision: string;
  policyVersion: 2;
  cause: "original" | "receipt" | "reversal";
  effectiveAt: number;
  recordedAt: number;
  paidAtDeadlineCents: number;
}

export interface HomeMilestoneHistoryReport {
  revision: string;
  policyVersion: 2;
  cause: RecordedHomeMilestoneReport["cause"];
  paidAtDeadlineCents: number;
  targetCents: number;
  effectiveAt: string;
  recordedAt: string;
  outcome: "met" | "missed";
}

/** Present only recorded deadline reports for this exact milestone observation.
 * Receipt dates and current balances cannot reconstruct what Home reported before.
 */
export function projectRecordedHomeMilestoneHistory(input: {
  deadline: number;
  targetCents: number;
  launchAt: number;
  observedAt: number;
  reports: readonly RecordedHomeMilestoneReport[];
}): HomeMilestoneHistoryReport[] | null {
  const { deadline, targetCents, launchAt, observedAt, reports } = input;
  if (![deadline, targetCents, launchAt, observedAt].every(Number.isSafeInteger) ||
      launchAt < 0 || deadline <= launchAt || observedAt < launchAt || targetCents <= 0 ||
      ![deadline, launchAt, observedAt].every(at => Number.isFinite(new Date(at).getTime()))) return null;
  const expected = targetCents === targets[0] ? launchDeadline(launchAt, 0)
    : targetCents === targets[1] ? launchDeadline(launchAt, 1) : null;
  if (deadline !== expected) return null;
  const revisions = new Map<string, RecordedHomeMilestoneReport>();
  for (const report of reports) {
    if (report.deadline !== deadline || report.recordedAt > observedAt) continue;
    if (!Number.isSafeInteger(report.recordedAt) || report.recordedAt <= deadline ||
        !Number.isSafeInteger(report.effectiveAt) || report.effectiveAt < launchAt || report.effectiveAt > deadline ||
        !Number.isSafeInteger(report.paidAtDeadlineCents) || report.paidAtDeadlineCents < 0 ||
        report.policyVersion !== 2 || !["original", "receipt", "reversal"].includes(report.cause) ||
        typeof report.revision !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(report.revision)) return null;
    const prior = revisions.get(report.revision);
    if (prior && (prior.deadline !== report.deadline || prior.policyVersion !== report.policyVersion ||
        prior.cause !== report.cause || prior.effectiveAt !== report.effectiveAt ||
        prior.recordedAt !== report.recordedAt || prior.paidAtDeadlineCents !== report.paidAtDeadlineCents)) return null;
    revisions.set(report.revision, report);
  }
  if (!revisions.size) return null;
  const ordered = [...revisions.values()].sort((a, b) => a.recordedAt - b.recordedAt ||
    Number(b.cause === "original") - Number(a.cause === "original") || a.revision.localeCompare(b.revision));
  if (ordered[0].cause !== "original" || ordered.filter(report => report.cause === "original").length !== 1) return null;
  return ordered.map(report => ({
    revision: report.revision, policyVersion: 2, cause: report.cause,
    paidAtDeadlineCents: report.paidAtDeadlineCents, targetCents,
    effectiveAt: new Date(report.effectiveAt).toISOString(),
    recordedAt: new Date(report.recordedAt).toISOString(),
    outcome: report.paidAtDeadlineCents >= targetCents ? "met" : "missed",
  }));
}

/** Project the two original cumulative Home targets from one scoped observation.
 * A subset or stale balance can never produce progress, gap, or pace figures.
 */
export function projectHomeMilestones(input: {
  launchAt: number;
  now: number;
  paidCents: number | null;
  complete: boolean;
}): HomeMilestone[] {
  const { launchAt, now, paidCents, complete } = input;
  if (!Number.isSafeInteger(launchAt) || launchAt < 0 || !Number.isSafeInteger(now) || now < launchAt) return [];
  const validBalance = Number.isSafeInteger(paidCents) && paidCents! >= 0;
  const trusted = complete && validBalance;
  return targets.map((targetCents, index) => {
    const deadline = launchDeadline(launchAt, index);
    const timeLeftMs = Math.max(0, deadline - now);
    const remainingCents = trusted ? Math.max(0, targetCents - paidCents!) : null;
    const progressPercent = trusted
      ? remainingCents === 0 ? 100 : Math.min(99.9, paidCents! / targetCents * 100)
      : null;
    const requiredDailyCents = trusted && remainingCents! > 0 && timeLeftMs >= dayMs
      ? Math.ceil(remainingCents! * dayMs / (timeLeftMs * 100)) * 100
      : null;
    return { targetCents, deadline, remainingCents, progressPercent, requiredDailyCents,
      timeLeftMs: trusted && timeLeftMs < dayMs ? timeLeftMs : null, complete: trusted };
  });
}
