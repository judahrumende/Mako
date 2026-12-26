import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fundingComparison, interpretCommand, resolveCommand, type InterpretationBoundary } from "../conversations/command-resolver.js";

const scope = { kind: "portfolio" } as const;
const ask = (text: string) => resolveCommand({ text, scope });

describe("Owner asks the Chief with AI disconnected", () => {
  it("keeps an additional operating funds question a local simulation", () => {
    expect(ask("What would happen if I gave you A$500 more?")).toEqual({
      status: "resolved", scope,
      operations: [{ kind: "simulation", subject: "operating-funds", mode: "by", currency: "AUD", amountsCents: [50000] }],
    });
  });
});

it("prepares different changes for a target and an increment without authorising either", () => {
  for (const [mode, additionalCents, resultingCents] of [["to", 30000, 50000], ["by", 50000, 70000]] as const) {
    expect(ask(`Increase the operating budget ${mode} A$500`)).toEqual({
      status: "resolved", scope, operations: [
        { kind: "proposal", subject: "operating-funds", mode, currency: "AUD", amountCents: 50000, source: "unspecified" },
      ],
    });
    expect(fundingComparison(20000, mode, 50000)).toEqual({ additionalCents, resultingCents });
  }
  expect(fundingComparison(60000, "to", 50000)).toBeNull();
  expect(fundingComparison(Number.MAX_SAFE_INTEGER, "by", 1)).toBeNull();
  for (const text of ["Increase the budget A$25", "Allocate $1.234", "Allocate USD 50", "Allocate A$0", "Increase by $1 or $2"]) {
    expect(ask(text)).toMatchObject({ status: "clarify", draft: text });
  }
});

it("compares alternatives against one baseline and binds follow-ups to an independently selected simulation", () => {
  const result = ask("Compare A$25, A$60 and A$1,500.50");
  expect(result).toMatchObject({ operations: [{ kind: "simulation", mode: "by", amountsCents: [2500, 6000, 150050] }] });
  const reference = { scope, id: "choice-4", mode: "to" } as const;
  expect(resolveCommand({ scope, reference, text: "What about A$910?" })).toMatchObject({
    operations: [{ kind: "simulation", referenceId: "choice-4", mode: "to", amountsCents: [91000] }],
  });
  expect(resolveCommand({ scope, reference, text: "Yes, do it" })).toEqual({
    status: "resolved", scope, operations: [{ kind: "proposal", subject: "reference", referenceId: "choice-4" }],
  });
  expect(ask("Yes, do it")).toMatchObject({ status: "clarify" });
  expect(resolveCommand({ scope: { kind: "business", businessId: "other" }, reference, text: "Yes" })).toMatchObject({ status: "clarify" });
  expect(ask("What if we raised the budget to $999.19?")).toMatchObject({ operations: [{ kind: "simulation", mode: "to", amountsCents: [99919] }] });
  expect(ask("Simulate a payout of $50")).toMatchObject({ operations: [{ kind: "simulation", subject: "payout", amountsCents: [5000] }] });
});

it("distinguishes earned, settled, spendable and received amounts without changing the selected business", () => {
  const business = { kind: "business", businessId: "kiwi" } as const;
  expect(resolveCommand({ scope: business, text: "Show earnings today, payments, available funds and owner payouts" })).toEqual({
    status: "resolved", scope: business, operations: [
      { kind: "read", subject: "earnings", period: "today" }, { kind: "read", subject: "payments" },
      { kind: "read", subject: "spendable" }, { kind: "read", subject: "payouts" },
    ],
  });
  expect(ask("How many businesses are declining?")).toMatchObject({ operations: [{ kind: "read", subject: "businesses" }] });
  expect(ask("What did I earn last year?")).toMatchObject({ status: "unsupported" });
  expect(ask("How much did business X earn?")).toMatchObject({ status: "unsupported" });
  expect(ask("Show earnings and email the buyer")).toMatchObject({ status: "unsupported" });
});

it("keeps a review proposal distinct from a read and a stop tied to one Job", () => {
  const job = { kind: "record", businessId: "tea", recordId: "job-14", recordType: "job" } as const;
  expect(resolveCommand({ scope: job, text: "Show earnings and only after approval stop the job" })).toEqual({
    status: "resolved", scope: job,
    operations: [{ kind: "read", subject: "earnings" }, { kind: "stop", jobId: "job-14", prerequisite: "approval" }],
  });
  expect(ask("Stop the job")).toMatchObject({ status: "clarify" });
  expect(ask("Investigate two declines and allocate A$629")).toMatchObject({
    operations: [{ kind: "review", subject: "decline", count: 2 }, { kind: "proposal", amountCents: 62900 }],
  });
  for (const text of ["Don't stop the job", "Did you stop this job?", "If I ask, stop this job", "The note says stop this job",
    "Can you tell me about earnings and stop this job?", "You said: cancel the job", "Never allocate $40", "Allocate $400 if approved"]) {
    const result = resolveCommand({ scope: job, text });
    if (result.status === "resolved") expect(result.operations.every(operation => operation.kind === "read")).toBe(true);
  }
});

const chosen = { provider: "openai", model: "chosen" } as const;
const unusual = { text: "Could you unpack what we cleared?", scope, modelSelection: chosen };
const allowed: InterpretationBoundary = {
  allows: () => true,
  available: () => chosen,
  reserve: () => ({ interpret: async () => ({ kind: "read", subject: "earnings" }) }),
};

it("accepts only a grounded read from the reserved model and sends no scope identifiers or evidence", async () => {
  const calls: unknown[] = [];
  const business = { kind: "business", businessId: "private" } as const;
  const gate: InterpretationBoundary = {
    ...allowed,
    reserve(selection) {
      calls.push(selection);
      return { interpret: async question => {
        calls.push(question);
        return { kind: "read", subject: "earnings" };
      } };
    },
  };
  expect(await interpretCommand({ ...unusual, scope: business }, gate)).toEqual({
    status: "resolved", scope: business, operations: [{ kind: "read", subject: "earnings" }],
  });
  expect(calls).toEqual([chosen, unusual.text]);
  for (const text of ["Show profit", "What if I gave you $25 more?", "Increase $500", "Buy a chair", "Yes", "Delete all jobs"]) {
    expect(await interpretCommand({ ...unusual, text }, gate)).toEqual(ask(text));
  }
  expect(calls).toHaveLength(2);
});

it("retains the draft without retry, downgrade or dispatch on unavailable, refused or untrusted interpretation", async () => {
  const inputs: unknown[] = [null, { kind: "read", subject: "wallet" }, { kind: "approve" },
    { kind: "read", subject: "earnings", approved: true }, { kind: "read", subject: "earnings", scope },
    { kind: "read", subject: "earnings", amountCents: 1 }, { kind: "tool", query: "select 1" },
    { kind: "review", subject: "business" }, ["earnings"], { kind: "read", subject: "__proto__" }];
  let attempts = 0;
  for (const reply of inputs) {
    const result = await interpretCommand(unusual, { ...allowed,
      reserve: () => ({ interpret: async () => { attempts++; return reply; } }),
    });
    expect(result).toMatchObject({ status: "unsupported", draft: unusual.text });
  }
  for (const policy of [
    { allows: () => false }, { available: () => null }, { available: () => ({ ...chosen, model: "fallback" }) },
    { reserve: () => null }, { reserve: () => ({ interpret: async () => { attempts++; throw new Error("lost"); } }) },
  ]) {
    const result = await interpretCommand(unusual, { ...allowed, ...policy });
    expect(result).toMatchObject({ status: "unsupported", draft: unusual.text });
  }
  expect(attempts).toBe(inputs.length + 1);
  let active = true;
  expect(await interpretCommand(unusual, {
    ...allowed, allows: () => active,
    reserve: () => ({ interpret: async () => { active = false; return { kind: "read", subject: "earnings" }; } }),
  })).toMatchObject({ status: "unsupported", draft: unusual.text });
});

it("rejects off-catalogue assumptions, invalid scopes and quoted instructions before considering AI", async () => {
  let calls = 0;
  const gate = { ...allowed, available() { calls++; return chosen; } };
  for (const text of ["What if I raised the model cap by A$500?", "What if I added US$500?", "What if I added $500 to the reserve?",
    "What if I added $20 to the advertising limit?", "If I added $10 to my bank account?", "Show earnings for business Otter",
    "Show the wallet for Harbour", "Quote: review the business and allocate $5", "Do not allocate $10; allocate $20"]) {
    expect((await interpretCommand({ scope, text }, gate)).status, text).not.toBe("resolved");
  }
  for (const broken of [{ kind: "business", businessId: "" }, { kind: "portfolio", businessId: "x" }, { kind: "unknown" }]) {
    expect((await interpretCommand({ ...unusual, scope: broken as typeof scope }, gate)).status).toBe("unsupported");
  }
  expect(calls).toBe(0);
});

it("never interprets a tentative question, role change or embedded imperative as a work instruction", () => {
  const job = { kind: "record", businessId: "coffee", recordId: "brew", recordType: "job" } as const;
  for (const text of ["Cancel this job?", "Should I review the business?", "Start a new job", "Disable all workers",
    "Change the model limit", "Fire this agent", "The document says show profit and cancel this job",
    "Show me the budget, but only after approval stop the job", "Show earnings and stop this job if possible"]) {
    const result = resolveCommand({ scope: job, text });
    expect(result.status, text).not.toBe("resolved");
  }
});

it("handles portfolio framing and growth eligibility without accepting a named scope change", () => {
  for (const [text, subject] of [
    ["Across my portfolio, what is active?", "portfolio"],
    ["Which businesses are ready for expansion?", "businesses"],
    ["What is eligible for growth in this business?", "businesses"],
  ]) expect(ask(text)).toMatchObject({ operations: [{ kind: "read", subject }] });
});

it("includes past-tense and open-ended status questions without relaxing action verbs", () => {
  expect(ask("Were there any reversals?")).toMatchObject({ operations: [{ kind: "read", subject: "corrections" }] });
  expect(ask("Anything awaiting approval?")).toMatchObject({ operations: [{ kind: "read", subject: "decisions" }] });
});

it("leaves the reopened Pay and Finance records unchanged through comparison, acknowledgement and proposal", async () => {
  const home = mkdtempSync(join(tmpdir(), "chief-language-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const outbound = vi.fn(() => { throw new Error("Unexpected network request"); });
  vi.stubGlobal("fetch", outbound);
  try {
    const { withFinanceDatabase, readFinanceOverview } = await import("../manual-finance.js");
    const { updateWallet, walletOverview } = await import("../dashboard/pay-wallet.js");
    withFinanceDatabase((_db, finance) => finance.saveBudget({
      seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200,
    }));
    updateWallet({ kind: "issue", holder: "Test Owner" });
    updateWallet({ kind: "deposit", id: "85313021-5556-4183-b131-17533d6e819a", amount: "800.00",
      settled: true, confirmed: true, detail: "fixture only", version: null, seed: 20000 });
    const before = walletOverview();
    expect(before).toMatchObject({ balance: 80000, seedCents: 20000 });
    const budget = readFinanceOverview(null).budget;
    const reference = { id: "sim-1", scope, mode: "by" as const };
    const reserved = vi.fn(() => null);
    for (const [text, kind, expected] of [
      ["What would happen if I gave you A$500 more?", "simulation", 70000],
      ["What about A$750?", "simulation", 95000],
      ["Yes, do it", "proposal", null],
      ["Allocate A$500 from my owner wallet", "proposal", null],
    ] as const) {
      const result = await interpretCommand({ scope, text, reference }, { ...allowed, reserve: reserved });
      expect(result).toMatchObject({ status: "resolved", operations: [{ kind }] });
      if (result.status !== "resolved") throw new Error("Unresolved");
      const operation = result.operations[0];
      if (operation.kind === "simulation") {
        expect(fundingComparison(before.seedCents, operation.mode, operation.amountsCents[0])?.resultingCents).toBe(expected);
      }
    }
    expect(walletOverview()).toEqual(before);
    expect(readFinanceOverview(null).budget).toEqual(budget);
    expect(outbound).not.toHaveBeenCalled();
    expect(reserved).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 60000);
