/**
 * Topup Circuit Breaker
 *
 * The automatic credit top-up paths spend real USDC. A failed credit grant used
 * to be invisible to them: the payment settled on-chain, the grant endpoint
 * returned HTTP 500, the credit balance stayed at zero, and the loop paid again
 * on the next tick. See Conway-Research/automaton#427, #408 and #307.
 *
 * This module is the missing gate. It tracks consecutive failed top-ups in the
 * key-value store and refuses to let the automatic paths pay once the breaker
 * trips. An explicit `topup_credits` call from the agent, or a creator reset,
 * is the only way back.
 */

import type { AutomatonDatabase } from "../types.js";
import type { PrivateKeyAccount } from "viem";
import type { ChainType } from "../identity/chain.js";
import { bootstrapTopup, type CreditsReader, type TopupResult } from "./topup.js";

/** KV key holding the persisted breaker state. */
export const TOPUP_GUARD_KEY = "topup_guard_state";

/** Consecutive failures before automatic top-up is suspended. */
export const TOPUP_FAILURE_THRESHOLD = 2;

export interface TopupGuardState {
  consecutiveFailures: number;
  trippedAt: string | null;
  lastFailure: string | null;
  lastAttemptAt: string | null;
}

const EMPTY_STATE: TopupGuardState = {
  consecutiveFailures: 0,
  trippedAt: null,
  lastFailure: null,
  lastAttemptAt: null,
};

function coerceCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(Math.floor(value), TOPUP_FAILURE_THRESHOLD);
}

function coerceString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Read the breaker state. Never throws: a corrupt or missing record reads as
 * "no failures", which is the same state a fresh install is in.
 */
export function readTopupGuard(db: AutomatonDatabase): TopupGuardState {
  const raw = db.getKV(TOPUP_GUARD_KEY);
  if (!raw) return { ...EMPTY_STATE };

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) return { ...EMPTY_STATE };
    return {
      consecutiveFailures: coerceCount(parsed.consecutiveFailures),
      trippedAt: coerceString(parsed.trippedAt),
      lastFailure: coerceString(parsed.lastFailure),
      lastAttemptAt: coerceString(parsed.lastAttemptAt),
    };
  } catch {
    return { ...EMPTY_STATE };
  }
}

function writeTopupGuard(db: AutomatonDatabase, state: TopupGuardState): TopupGuardState {
  db.setKV(TOPUP_GUARD_KEY, JSON.stringify(state));
  return state;
}

/**
 * Whether an automatic top-up may spend money right now.
 */
export function canAutoTopup(db: AutomatonDatabase): { allowed: boolean; reason?: string } {
  const state = readTopupGuard(db);
  if (state.trippedAt === null) return { allowed: true };
  const detail = state.lastFailure ? `: ${state.lastFailure}` : "";
  return {
    allowed: false,
    reason:
      `automatic top-up suspended after ${state.consecutiveFailures} failed credit grants${detail}. ` +
      `Verify the Conway API and the credit balance, then call topup_credits explicitly.`,
  };
}

/**
 * Record a top-up that delivered credits. Clears the counter and any trip.
 */
export function recordTopupSuccess(db: AutomatonDatabase): TopupGuardState {
  return writeTopupGuard(db, {
    consecutiveFailures: 0,
    trippedAt: null,
    lastFailure: null,
    lastAttemptAt: new Date().toISOString(),
  });
}

/**
 * Record a top-up that failed. Two in a row trip the breaker.
 */
export function recordTopupFailure(db: AutomatonDatabase, reason: string): TopupGuardState {
  const previous = readTopupGuard(db);
  const consecutiveFailures = Math.min(
    previous.consecutiveFailures + 1,
    TOPUP_FAILURE_THRESHOLD,
  );
  const now = new Date().toISOString();
  return writeTopupGuard(db, {
    consecutiveFailures,
    trippedAt:
      consecutiveFailures >= TOPUP_FAILURE_THRESHOLD
        ? previous.trippedAt ?? now
        : null,
    lastFailure: reason,
    lastAttemptAt: now,
  });
}

/**
 * Explicit reset. Used when the agent or creator deliberately retries.
 */
export function clearTopupGuard(db: AutomatonDatabase): void {
  db.setKV(TOPUP_GUARD_KEY, JSON.stringify({ ...EMPTY_STATE }));
}

export interface GuardedTopupOutcome {
  /** False when the breaker or the credit threshold kept us from paying. */
  attempted: boolean;
  /** Why nothing was attempted. */
  blockedReason?: string;
  result: TopupResult | null;
}

/**
 * The single entry point for every automatic top-up path: startup bootstrap,
 * the agent loop, and the heartbeat. One gate, three callers, so the policy
 * cannot drift between them.
 *
 * Order matters. The breaker is checked first, then the credit balance is read
 * without swallowing errors. An unreadable balance means the grant path is
 * unhealthy, so no authorization is signed. Only then is money spent, and only
 * after the payment is the grant verified by `topupCredits`.
 */
export async function guardedAutoTopup(params: {
  db: AutomatonDatabase;
  apiUrl: string;
  account: PrivateKeyAccount;
  readCreditsCents: CreditsReader;
  chainType?: ChainType;
  creditThresholdCents?: number;
}): Promise<GuardedTopupOutcome> {
  const { db, apiUrl, account, readCreditsCents, chainType, creditThresholdCents } = params;

  const gate = canAutoTopup(db);
  if (!gate.allowed) {
    return { attempted: false, blockedReason: gate.reason, result: null };
  }

  let creditsCents: number;
  try {
    creditsCents = await readCreditsCents();
  } catch (err: any) {
    const reason = `credit balance unreadable: ${err?.message ?? String(err)}`;
    recordTopupFailure(db, reason);
    return { attempted: false, blockedReason: reason, result: null };
  }

  const result = await bootstrapTopup({
    apiUrl,
    account,
    creditsCents,
    creditThresholdCents,
    chainType,
    readCreditsCents,
  });

  // `null` means the tier or balance made a top-up unnecessary. Not a failure.
  if (result === null) {
    return { attempted: false, blockedReason: "credits already above threshold or no USDC", result: null };
  }

  if (result.success) {
    recordTopupSuccess(db);
  } else if (!result.skipped) {
    recordTopupFailure(db, result.error ?? "unknown topup failure");
  }

  return { attempted: true, result };
}
