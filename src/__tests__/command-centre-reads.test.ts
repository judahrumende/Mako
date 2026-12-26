import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reconcileVentures } from "../commerce/ventures.js";
import { answerCommandRead } from "../conversations/command-reads.js";
import { readFinanceOverview, withFinanceDatabase } from "../manual-finance.js";

const observedAt = Date.parse("2026-12-08T00:00:00+08:00");
const request = {
  text: "What have I earned, what can I spend and what have I actually received?",
  scope: { kind: "portfolio" }, workMode: "text", modelSelection: null,
} as const;
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "chief-reads-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_FINANCE", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "1");
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected network request"); }));
});
afterEach(() => {
  const outbound = globalThis.fetch;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
  expect(outbound).not.toHaveBeenCalled();
});

it("answers every requested finance facet from the same unchanged portfolio", () => {
  withFinanceDatabase((_, finance) => finance.saveBudget({
    seedCents: 20_000, reserveCents: 5_000, reinvestPercent: 25, minimumReturnPercent: 200,
  }));
  const before = readFinanceOverview(null);
  const answer = answerCommandRead(request, observedAt);
  expect(answer).toMatchObject({ operationType: "finance", observedAt, jobId: null, approvalId: null });
  expect(answer?.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "seed", recorded: 20_000 }),
    expect.objectContaining({ key: "profit", calculated: null, reason: "missing_costs" }),
    expect.objectContaining({ key: "spendable", calculated: 15_000 }),
    expect.objectContaining({ key: "ownerReceipts", recorded: null, reason: "pre_launch" }),
  ]));
  expect(readFinanceOverview(null)).toEqual(before);
});

it("keeps a Business read scoped and leaves unverified trading figures unknown", () => {
  reconcileVentures(["north", "south"].map(key => ({
    key, name: key, brief: "private", startedAt: Date.parse("2026-12-01T00:00:00+08:00"),
    exposure: 10, netCents: 100_000, pending: false, completed: false, priority: 1, evidence: "private",
  })), observedAt);
  const text = "Which Businesses are ready for expansion?";
  const portfolio = answerCommandRead({ ...request, text }, observedAt);
  expect(portfolio).toMatchObject({
    operationType: "portfolio", coverage: { assessed: 0, missing: 2, total: 2 },
    summary: { templateCapacity: 100, launched: null }, jobId: null, approvalId: null,
  });
  if (!portfolio || !("summary" in portfolio)) throw Error("Expected portfolio evidence");
  const businessId = portfolio.rows[0].businessId;
  const scoped = answerCommandRead({ ...request, text, scope: { kind: "business", businessId } }, observedAt);
  expect(scoped).toMatchObject({
    coverage: { assessed: 0, missing: 1, total: 1 }, rows: [{ businessId, weeklyNetCents: null }],
  });
  expect(JSON.stringify(scoped)).not.toContain(portfolio.rows[1].businessId);
  expect(JSON.stringify(scoped)).not.toContain("private");
});

it("recognises the portfolio status list as one question", () => {
  expect(answerCommandRead({ ...request,
    text: "Which Businesses are operating, declining or eligible for growth?",
  }, observedAt)).toMatchObject({ operationType: "portfolio", sources: [{ availability: "unavailable" }] });
});

it("declines unsupported or disabled reads without dropping part of a request", () => {
  for (const text of [
    "What have I earned this month?", "Which Businesses qualify today?", "What are my operating funds?",
    "Check earnings and investigate two declines", "Show earnings and allocate A$500",
    "Show earnings and businesses", "Show earnings and sources", "Show portfolio and businesses",
  ]) expect(answerCommandRead({ ...request, text }, observedAt), text).toBeUndefined();
  for (const overrides of [
    { workMode: "work" }, { attachments: ["invoice"] },
    { modelSelection: { provider: "openai", model: "gpt-6-luna" } },
    { scope: { kind: "business", businessId: "north" } },
    { scope: { kind: "record", businessId: "north", recordId: "one", recordType: "job" }, text: "Show businesses" },
  ] as const) expect(answerCommandRead({ ...request, ...overrides }, observedAt)).toBeUndefined();
  const businesses = { ...request, text: "Which Businesses qualify?" };
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_FINANCE", "0");
  expect(answerCommandRead(request, observedAt)).toBeUndefined();
  expect(answerCommandRead(businesses, observedAt)?.operationType).toBe("portfolio");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_FINANCE", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "0");
  expect(answerCommandRead(businesses, observedAt)).toBeUndefined();
  expect(answerCommandRead(request, observedAt)?.operationType).toBe("finance");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "0");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "1");
  expect(answerCommandRead(request, observedAt)).toBeUndefined();
  expect(answerCommandRead(businesses, observedAt)).toBeUndefined();
});
