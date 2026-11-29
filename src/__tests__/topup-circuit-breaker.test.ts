/**
 * Topup circuit breaker integration.
 *
 * Regression for Conway-Research/automaton#427, #408 and #307: the payment
 * settles on-chain, the credit grant fails, and the automatic top-up path pays
 * again. The decisive assertion is the number of payments signed, not the
 * return value.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { privateKeyToAccount } from "viem/accounts";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";

// The transport is not what this test is about. `x402Fetch` is the function
// that signs and submits an EIP-3009 authorization, so counting its calls
// counts money leaving the wallet.
const x402FetchMock = vi.fn();

vi.mock("../conway/x402.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../conway/x402.js")>();
  return {
    ...actual,
    x402Fetch: (...args: unknown[]) => x402FetchMock(...args),
    getUsdcBalance: vi.fn(async () => 100),
  };
});

const { guardedAutoTopup, canAutoTopup, readTopupGuard } = await import(
  "../conway/topup-guard.js"
);

// Deterministic throwaway key. Never funded, never used on a network.
const TEST_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;

function makeTmpDbPath(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "automaton-topup-breaker-"));
  return path.join(tmpDir, "test.db");
}

describe("guardedAutoTopup", () => {
  let db: AutomatonDatabase;
  const account = privateKeyToAccount(TEST_KEY);
  const apiUrl = "https://api.example.invalid";

  const baseParams = () => ({
    db,
    apiUrl,
    account,
    // The grant never lands: the balance stays at zero after every payment.
    readCreditsCents: async () => 0,
  });

  beforeEach(() => {
    db = createDatabase(makeTmpDbPath());
    x402FetchMock.mockReset();
    // Payment endpoint accepts and settles, credits never arrive.
    x402FetchMock.mockResolvedValue({
      success: true,
      status: 200,
      response: { credits_cents: 500 },
    });
  });

  afterEach(() => {
    try { db.close(); } catch { /* already closed */ }
  });

  it("reports paid-but-uncredited instead of success", async () => {
    const outcome = await guardedAutoTopup(baseParams());

    expect(outcome.attempted).toBe(true);
    expect(outcome.result?.success).toBe(false);
    expect(outcome.result?.paidButUncredited).toBe(true);
    expect(x402FetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops paying after two failed grants", async () => {
    await guardedAutoTopup(baseParams());
    await guardedAutoTopup(baseParams());

    expect(x402FetchMock).toHaveBeenCalledTimes(2);
    expect(canAutoTopup(db).allowed).toBe(false);
    expect(readTopupGuard(db).consecutiveFailures).toBe(2);
  });

  it("makes zero payments once the breaker is tripped", async () => {
    await guardedAutoTopup(baseParams());
    await guardedAutoTopup(baseParams());
    const paymentsBefore = x402FetchMock.mock.calls.length;

    const third = await guardedAutoTopup(baseParams());

    expect(third.attempted).toBe(false);
    expect(third.blockedReason).toContain("suspended");
    // This is the money assertion: no new authorization was signed.
    expect(x402FetchMock.mock.calls.length).toBe(paymentsBefore);
    expect(x402FetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not sign a payment when the credit balance is unreadable", async () => {
    const outcome = await guardedAutoTopup({
      db,
      apiUrl,
      account,
      readCreditsCents: async () => {
        throw new Error("verify: HTTP 500 Database error");
      },
    });

    expect(outcome.attempted).toBe(false);
    expect(outcome.blockedReason).toContain("unreadable");
    expect(x402FetchMock).not.toHaveBeenCalled();
  });

  it("resumes after a top-up that actually delivers credits", async () => {
    await guardedAutoTopup(baseParams());
    await guardedAutoTopup(baseParams());
    expect(canAutoTopup(db).allowed).toBe(false);

    // Credits really arrive this time.
    let balance = 0;
    const delivered = await guardedAutoTopup({
      db,
      apiUrl,
      account,
      readCreditsCents: async () => balance,
    }).catch(() => null);

    // Still tripped: the breaker must not pay to find out.
    expect(delivered?.attempted).toBe(false);

    // A deliberate reset followed by a healthy top-up clears it.
    const { clearTopupGuard } = await import("../conway/topup-guard.js");
    clearTopupGuard(db);
    x402FetchMock.mockImplementation(async () => {
      balance += 500;
      return { success: true, status: 200, response: { credits_cents: 500 } };
    });

    const recovered = await guardedAutoTopup({
      db,
      apiUrl,
      account,
      readCreditsCents: async () => balance,
    });

    expect(recovered.result?.success).toBe(true);
    expect(canAutoTopup(db).allowed).toBe(true);
    expect(readTopupGuard(db).consecutiveFailures).toBe(0);
  });
});
