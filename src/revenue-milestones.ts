export const milestones = [
  { id: "week", label: "1 week", targetAud: 1_000 },
  { id: "month", label: "1 month", targetAud: 10_000 },
  { id: "halfYear", label: "6 months", targetAud: 100_000 },
  { id: "year", label: "1 year", targetAud: 1_000_000 },
] as const;

type Milestone = (typeof milestones)[number];
export type RevenueTargets = Record<Milestone["id"], number>;

type ForecastInput = {
  startedAt: number | null;
  now: number;
  targets: RevenueTargets;
  agents: { id: string; collected: { settledAt: number; amountCents: bigint }[] }[];
  historyComplete: boolean;
};

type MilestoneRow = {
  id: Milestone["id"];
  label: Milestone["label"];
  targetAud: number;
  deadline: number | null;
  collectedAud: number | null;
  projectedAud: number | null;
  gapAud: number | null;
  status: "waiting" | "insufficient-data" | "on-track" | "behind" | "met" | "missed";
  agents: { id: string; projectedAud: number | null }[];
};

const DAY_MS = 86_400_000;
const CENTS_PER_AUD = 100n;
const calendarMonths = { month: 1, halfYear: 6, year: 12 } satisfies Record<
  Exclude<Milestone["id"], "week">,
  number
>;

function deadlineFor(startedAt: number, id: Milestone["id"]): number {
  if (id === "week") return startedAt + 7 * DAY_MS;
  const date = new Date(startedAt);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + calendarMonths[id] + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.getTime();
}

function toAud(cents: bigint): number {
  return Number(cents) / Number(CENTS_PER_AUD);
}

function gapAud(target: bigint, total: bigint): number {
  return target > total ? toAud(target - total) : 0;
}

export function forecastMilestones(input: ForecastInput): MilestoneRow[] {
  const { startedAt, now, targets, agents, historyComplete } = input;
  const windowStart = Math.max(startedAt ?? now, now - 28 * DAY_MS);
  const windowMs = now - windowStart;

  return milestones.map(({ id, label }) => {
    const targetAud = targets[id];
    const row = {
      id, label, targetAud,
      deadline: null,
      collectedAud: null,
      projectedAud: null,
      gapAud: null,
      agents: [],
    };
    if (startedAt === null) return { ...row, status: "waiting" };

    const deadline = deadlineFor(startedAt, id);
    const expired = now >= deadline;
    if (expired && !historyComplete) return { ...row, deadline, status: "insufficient-data" };

    const cutoff = Math.min(now, deadline);
    const receiptDays = new Set<number>();
    const totals = agents.map(({ id, collected }) => {
      let observed = 0n;
      let recent = 0n;
      for (const { settledAt, amountCents } of collected) {
        if (settledAt < startedAt || settledAt > cutoff) continue;
        observed += amountCents;
        if (!expired && settledAt >= windowStart) {
          recent += amountCents;
          receiptDays.add(Math.floor(settledAt / DAY_MS));
        }
      }
      return { id, observed, recent };
    });
    const collected = totals.reduce((sum, { observed }) => sum + observed, 0n);
    const collectedAud = toAud(collected);
    const target = BigInt(targetAud) * CENTS_PER_AUD;

    if (expired) {
      return {
        ...row, deadline, collectedAud,
        gapAud: gapAud(target, collected),
        status: collected >= target ? "met" : "missed",
      };
    }
    if (!historyComplete || windowMs < 3 * DAY_MS || receiptDays.size < 2) {
      return historyComplete && collected >= target
        ? { ...row, deadline, collectedAud, gapAud: 0, status: "met" }
        : { ...row, deadline, collectedAud, status: "insufficient-data" };
    }

    const remainingMs = BigInt(deadline - now);
    const elapsedMs = BigInt(windowMs);
    const projected = totals.map(({ id, observed, recent }) => ({
      id,
      cents: observed + (recent * remainingMs) / elapsedMs,
    }));
    const fleet = projected.reduce((sum, { cents }) => sum + cents, 0n);
    return {
      ...row, deadline, collectedAud,
      projectedAud: toAud(fleet),
      gapAud: gapAud(target, fleet),
      status: collected >= target ? "met" : fleet >= target ? "on-track" : "behind",
      agents: projected.map(({ id, cents }) => ({ id, projectedAud: toAud(cents) })),
    };
  });
}
