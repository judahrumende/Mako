/** Already verified earnings received by the Owner. Identity is portfolio-wide. */
export interface OwnerReceipt {
  id: string;
  cents: number;
  at: number;
  reversedAt?: number;
}

const targets = [
  [0, 100_000],
  [1, 1_000_000],
  [6, 10_000_000],
  [12, 100_000_000],
] as const;

function validTime(at: number) {
  return Number.isSafeInteger(at) && at >= 0 && Number.isFinite(new Date(at).getTime());
}

// #79 calendar convention. Clamp each month independently to the launch day.
export function launchDeadline(startedAt: number, months: number) {
  if (months === 0) return startedAt + 7 * 86_400_000;
  const date = new Date(startedAt);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(date.getTime());
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, last.getUTCDate()));
  return date.getTime();
}

function payoutHistory(launchAt: number, now: number, receipts: readonly OwnerReceipt[]) {
  const unique = new Map<string, OwnerReceipt>();
  for (const { id, at, cents, reversedAt } of receipts) {
    if (!validTime(at) || at < launchAt || at > now) continue;
    const key = id.trim();
    if (!key || !Number.isSafeInteger(cents) || cents <= 0 ||
        (reversedAt !== undefined && (!validTime(reversedAt) || reversedAt < at))) {
      throw new Error("Invalid Owner receipt.");
    }
    const prior = unique.get(key);
    if (prior && (prior.at !== at || prior.cents !== cents)) {
      throw new Error("Conflicting Owner receipts.");
    }
    // A stale replay of an original receipt cannot undo a reversal.
    const reversal = Math.min(prior?.reversedAt ?? Infinity, reversedAt ?? Infinity);
    unique.set(key, { id: key, at, cents, reversedAt: reversal <= now ? reversal : undefined });
  }
  // Collapse simultaneous changes so a same-instant reversal never meets a goal.
  const deltas = new Map<number, bigint>();
  const change = (at: number, delta: bigint) => deltas.set(at, (deltas.get(at) ?? 0n) + delta);
  for (const { at, cents, reversedAt } of unique.values()) {
    change(at, BigInt(cents));
    if (reversedAt !== undefined) change(reversedAt, -BigInt(cents));
  }
  let balance = 0n;
  return [...deltas].sort(([a], [b]) => a - b).map(([at, delta]) => {
    balance += delta;
    if (balance > Number.MAX_SAFE_INTEGER) throw new Error("Owner payout total exceeds safe cents.");
    return { at, cents: Number(balance) };
  });
}

/** Read-only projection. Only an established commercial launch starts the clock.
 * Deadlines are inclusive. Historical gaps use evidence active at that instant,
 * while a subsequent reversal can reopen the current shortfall.
 */
export function ownerClock(launchAt: number | null, now: number, receipts: readonly OwnerReceipt[]) {
  if (!validTime(now) || (launchAt !== null && !validTime(launchAt))) {
    throw new Error("Invalid Owner clock time.");
  }
  if (launchAt === null || launchAt > now) {
    return {
      status: "setup" as const, deadline: null, targetCents: targets[0][1],
      remainingCents: targets[0][1], paidCents: 0, missed: [], milestones: [],
    };
  }
  const history = payoutHistory(launchAt, now, receipts);
  const paidCents = history.at(-1)?.cents ?? 0;
  const milestones = targets.map(([months, targetCents]) => {
    const deadline = launchDeadline(launchAt, months);
    if (!validTime(deadline)) throw new Error("Invalid Owner payout deadline.");
    let paidByDeadline = 0;
    let metAt: number | null = null;
    for (const { at, cents } of history) {
      if (at <= deadline) paidByDeadline = cents;
      if (cents < targetCents) metAt = null;
      else metAt ??= at;
    }
    return {
      deadline, targetCents, metAt,
      paidAtDeadlineCents: now > deadline ? paidByDeadline : null,
      remainingCents: Math.max(0, targetCents - paidCents),
      gapAtDeadlineCents: now > deadline ? Math.max(0, targetCents - paidByDeadline) : null,
    };
  });
  const missed = milestones.filter(m => m.gapAtDeadlineCents).map(m => m.deadline);
  const current = milestones.find(m => now <= m.deadline);
  const { deadline, targetCents, remainingCents, metAt } = current ?? milestones[milestones.length - 1];
  const recovery = milestones.some(m => now > m.deadline && m.remainingCents > 0);
  const status = current
    ? (recovery ? "recovery" : "active")
    : (metAt === null ? "missed" : metAt > deadline ? "late" : "complete");
  return { status, deadline, targetCents, remainingCents, paidCents, missed, milestones };
}
