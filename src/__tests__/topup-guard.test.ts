/**
 * Topup circuit breaker state machine.
 *
 * The breaker exists because automatic top-up used to retry a failed credit
 * grant with real money. See Conway-Research/automaton#427, #408 and #307.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import {
  canAutoTopup,
  clearTopupGuard,
  readTopupGuard,
  recordTopupFailure,
  recordTopupSuccess,
  TOPUP_FAILURE_THRESHOLD,
} from "../conway/topup-guard.js";

function makeTmpDbPath(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "automaton-topup-guard-"));
  return path.join(tmpDir, "test.db");
}

describe("topup circuit breaker", () => {
  let dbPath: string;
  let db: AutomatonDatabase;

  beforeEach(() => {
    dbPath = makeTmpDbPath();
    db = createDatabase(dbPath);
  });

  afterEach(() => {
    try { db.close(); } catch { /* already closed */ }
  });

  it("starts closed with no failures recorded", () => {
    const state = readTopupGuard(db);
    expect(state.consecutiveFailures).toBe(0);
    expect(state.trippedAt).toBeNull();
    expect(canAutoTopup(db).allowed).toBe(true);
  });

  it("counts consecutive failures", () => {
    recordTopupFailure(db, "grant returned 500");
    expect(readTopupGuard(db).consecutiveFailures).toBe(1);
    expect(canAutoTopup(db).allowed).toBe(true);
  });

  it(`trips at ${TOPUP_FAILURE_THRESHOLD} consecutive failures`, () => {
    recordTopupFailure(db, "grant returned 500");
    recordTopupFailure(db, "grant returned 500");

    const state = readTopupGuard(db);
    expect(state.consecutiveFailures).toBe(TOPUP_FAILURE_THRESHOLD);
    expect(state.trippedAt).not.toBeNull();
    expect(state.lastFailure).toBe("grant returned 500");

    const gate = canAutoTopup(db);
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toContain("suspended");
  });

  it("keeps the original trip timestamp across further failures", () => {
    recordTopupFailure(db, "first");
    recordTopupFailure(db, "second");
    const trippedAt = readTopupGuard(db).trippedAt;

    recordTopupFailure(db, "third");
    expect(readTopupGuard(db).trippedAt).toBe(trippedAt);
    expect(readTopupGuard(db).consecutiveFailures).toBe(TOPUP_FAILURE_THRESHOLD);
  });

  it("a success resets the counter and clears the trip", () => {
    recordTopupFailure(db, "grant returned 500");
    recordTopupFailure(db, "grant returned 500");
    expect(canAutoTopup(db).allowed).toBe(false);

    recordTopupSuccess(db);

    const state = readTopupGuard(db);
    expect(state.consecutiveFailures).toBe(0);
    expect(state.trippedAt).toBeNull();
    expect(state.lastFailure).toBeNull();
    expect(canAutoTopup(db).allowed).toBe(true);
  });

  it("an explicit clear resets the breaker", () => {
    recordTopupFailure(db, "a");
    recordTopupFailure(db, "b");
    clearTopupGuard(db);
    expect(canAutoTopup(db).allowed).toBe(true);
  });

  it("persists across a fresh read from the same database", () => {
    recordTopupFailure(db, "a");
    recordTopupFailure(db, "b");
    db.close();

    db = createDatabase(dbPath);
    expect(canAutoTopup(db).allowed).toBe(false);
  });

  it("reads a corrupt record as untripped rather than throwing", () => {
    db.setKV("topup_guard_state", "{not json");
    const state = readTopupGuard(db);
    expect(state.consecutiveFailures).toBe(0);
    expect(canAutoTopup(db).allowed).toBe(true);
  });
});
