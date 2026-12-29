import { createHash } from "node:crypto";
import { readFinanceProjection } from "../manual-finance.js";
import type { LocalCommandHandler } from "./command-records.js";

export function isOperatingFundsQuestion(text: string) {
  return /^what are my operating funds[?.]?$/i.test(text.trim().replace(/\s+/g, " "));
}

export const operatingFunds: LocalCommandHandler = (request, observedAt) => {
  if (request.scope.kind !== "portfolio" || !isOperatingFundsQuestion(request.text)) return;
  let cents: number | null = null;
  let reason = "budget_unavailable";
  try {
    const budget = readFinanceProjection((_, finance) => finance.baseBudget());
    if (!budget.configured) reason = "budget_not_configured";
    else if (Number.isSafeInteger(budget.seedCents) && budget.seedCents >= 0) cents = budget.seedCents;
  } catch { /* A failed read remains a dated gap. Never substitute the default budget. */ }
  const missing = cents === null;
  const value = cents == null ? "unavailable" : "A$" + (cents / 100).toLocaleString("en-AU", {
    minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2,
  });
  const date = new Date(observedAt).toLocaleString("en-AU", {
    timeZone: "Australia/Perth", dateStyle: "medium", timeStyle: "short",
  });
  return {
    version: 1, kind: "answer", operationType: "operating_funds", state: "completed", observedAt,
    output: `Your operating funds are ${value}. Checked ${date} AWST. This is the configured starting capital.`,
    currency: "AUD", rows: [{ key: "seed", recorded: cents, source: "budget", ...(missing && { reason }) }],
    sources: [{ id: "budget", kind: "finance", observedAt: missing ? null : observedAt, availability: missing ? "missing" : "current",
      revision: missing ? null : createHash("sha256").update(JSON.stringify({ seedCents: cents })).digest("hex") }],
    coverage: { assessed: missing ? 0 : 1, missing: missing ? 1 : 0, total: 1 }, next: [], jobId: null, approvalId: null,
  };
};
