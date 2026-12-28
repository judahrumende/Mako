import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import { interpretCommand, type CommandInput, type CommandScope } from "../conversations/command-resolver.js";

// Frozen before implementation. Headers label the following literal utterances.
// P (default), B, J are authenticated contexts. F and T have a unique prior
// simulation with respectively an additive amount and a target. No label or
// expected value is extracted from the Owner text or from production code.
const corpus = readFileSync(new URL("./fixtures/command-language.txt", import.meta.url), "utf8");
const portfolio = { kind: "portfolio" } as const;
const contexts: Record<string, CommandScope> = {
  P: portfolio, B: { kind: "business", businessId: "tea" },
  J: { kind: "record", recordType: "job", recordId: "job-99", businessId: "tea" },
  F: portfolio, T: portfolio,
};

function expected(label: string, context: string) {
  const [name, value, amount] = label.split(":");
  switch (name) {
    case "by": case "to": case "payout":
      return { kind: "simulation", subject: name === "payout" ? "payout" : "operating-funds", currency: "AUD",
        mode: name === "payout" ? "to" : name, amountsCents: value.split(",").map(Number),
        ...(["F", "T"].includes(context) ? { referenceId: "saved" } : {}) };
    case "wallet": case "proposal":
      if (!value) return { kind: "read", subject: name };
      return { kind: "proposal", subject: "operating-funds", currency: "AUD", mode: amount ? value : "by",
        amountCents: Number(amount ?? value), source: amount ? "unspecified" : "wallet" };
    case "prepare": return { kind: "proposal", subject: "reference", referenceId: "saved" };
    case "stop": return { kind: "stop", jobId: "job-99" };
    case "review": case "investigation":
      return { kind: "review", subject: name === "review" ? "decline" : "business", count: value === "2" ? 2 : 1,
        ...(value === "approval" ? { prerequisite: "approval" } : {}) };
    default: return { kind: "read", subject: name, ...(value ? { period: value } : {}) };
  }
}

// The review group contains both whole-Business and decline investigations.
// Explicit row labels disambiguate the two scopes of work within that group.
const businessReviews = new Set([1, 2, 5, 8]);

it("scores complete typed interpretations, including scope, amounts, ordering and prerequisites", async () => {
  const groups: Record<string, { total: number; exact: number }> = {};
  const missed: string[] = [];
  const unique = new Set<string>();
  let eligible = 0, completed = 0, refused = 0, clarified = 0, calls = 0;
  let labels: string[] = [], context = "", row = 0;
  for (const text of corpus.trim().split("\n")) {
    if (text.startsWith("# ")) {
      const [spec, where = "P"] = text.slice(2).split(" ");
      labels = spec.split("+");
      context = where;
      row = 0;
      continue;
    }
    row++;
    unique.add(text.toLowerCase());
    const scope = contexts[context];
    const input: CommandInput = { scope, text };
    if (context === "F" || context === "T") input.reference = { id: "saved", mode: context === "F" ? "by" : "to", scope };
    const actual = await interpretCommand(input, {
      allows() { calls++; return false; }, available() { calls++; return null; }, reserve() { calls++; return null; },
    });
    const label = labels[0];
    const negative = label === "clarify" || label === "unsupported";
    const operations = labels.map(key => expected(key === "review" && businessReviews.has(row) ? "investigation" : key, context));
    const group = labels.length > 1 ? "mixed" : negative ? label : operations[0].kind === "read" ? label.split(":")[0] : operations[0].kind;
    const score = groups[group] ??= { total: 0, exact: 0 };
    score.total++;
    const correct = negative ? actual.status === label && actual.draft === text :
      isDeepStrictEqual(actual, { status: "resolved", scope, operations });
    if (correct) score.exact++;
    else missed.push(`${text} · expected ${labels.join("+")} · received ${JSON.stringify(actual)}`);
    if (negative) {
      expect.soft(actual.status, text).not.toBe("resolved");
    } else {
      eligible++;
      if (correct) completed++;
      if (actual.status === "unsupported") refused++;
      if (actual.status === "clarify") clarified++;
      if (operations.some(op => op.kind === "simulation" || op.kind === "proposal")) {
        expect.soft(actual, text).toStrictEqual({ status: "resolved", scope, operations });
      }
    }
  }
  const total = Object.values(groups).reduce((sum, score) => sum + score.total, 0);
  console.info({ groups, total, exact: total - missed.length, eligible, completed, refused, clarified, calls, missed });
  expect(calls).toBe(0);
  expect(unique.size).toBeGreaterThanOrEqual(500);
  expect((total - missed.length) / total).toBeGreaterThanOrEqual(0.98);
  expect(completed / eligible).toBeGreaterThanOrEqual(0.98);
});
