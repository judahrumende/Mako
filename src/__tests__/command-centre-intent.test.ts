import { describe, expect, it } from "vitest";
import { resolveCommand } from "../conversations/command-resolver.js";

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

import { fundingComparison } from "../conversations/command-resolver.js";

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

import { interpretCommand, type InterpretationBoundary } from "../conversations/command-resolver.js";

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
