import { readFinanceDatabase } from "../manual-finance.js";
import { financeReadSchema } from "../finance-read-schema.js";
import { readTradingIdentity } from "../trading-identity.js";
import { payoutMilestones } from "../operating-expenses.js";
import { operatingMandate } from "../operating-mandate.js";
import { textHealth } from "../inference/chatgpt-session.js";
import { openAiKey } from "../inference/openai-session.js";
import { connectionEvidence } from "../connection-evidence.js";

const maxMandateAge = 180 * 86_400_000;

export function autopilotLaunchStatus(now = Date.now()) {
  let mandate: ReturnType<typeof operatingMandate>["current"] = null;
  let mandateIssue: string | null = null;
  try {
    mandate = operatingMandate().current;
    if (!mandate || mandate.policyVersion < 3) mandateIssue = "Confirm the current operating mandate.";
    else if (mandate.confirmedAt > now || now - mandate.confirmedAt >= maxMandateAge) {
      mandateIssue = "Review the expired operating mandate.";
    } else if (!mandate.terms.research || !mandate.terms.openAi || !mandate.terms.monthlyUsdCents) {
      mandateIssue = "The initial review needs research and OpenAI permission and a nonzero fleet USD ceiling.";
    }
  } catch {
    mandateIssue = "The operating mandate could not be verified.";
  }
  function connection(read: () => ReturnType<typeof textHealth>) {
    try {
      const health = read();
      return { state: health?.state ?? "unconfigured", lastSuccessAt: health?.lastSuccessAt ?? null };
    } catch {
      return { state: "unavailable", lastSuccessAt: null };
    }
  }
  const chat = connection(textHealth);
  const api = connection(() => {
    const key = openAiKey();
    return key ? connectionEvidence("openai", key).status() : undefined;
  });
  let bank = { state: "unavailable", lastSuccessAt: null as number | null };
  let identity = { state: "unavailable", reasons: [] as string[] };
  try {
    const evidence = readFinanceDatabase(db => {
      const at = db.prepare<[], number>(financeReadSchema(db).sql(
        "SELECT confirmedAt FROM bank_confirmation CROSS JOIN bank_details")).pluck().get();
      return { at, identity: readTradingIdentity(db) };
    });
    const at = evidence?.at;
    bank = at && at <= now ? { state: now - at < 90 * 86_400_000 ? "manual" : "stale", lastSuccessAt: at }
      : { state: "missing", lastSuccessAt: null };
    const trading = evidence?.identity;
    identity = { state: trading && !trading.invoiceBlocked && !trading.unresolved.length ? "confirmed" : "needs review",
      reasons: trading?.unresolved ?? ["Confirm invoice identity, registration and tax treatment."] };
  } catch {
    // Read failures must remain distinct from a confirmed empty configuration.
  }
  return { mandateRevision: mandate?.revision ?? null, mandateIssue, chat, api, bank, identity, payoutMilestones };
}
