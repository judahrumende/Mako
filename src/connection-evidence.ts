import { createHash } from "node:crypto";
import { privateRead, privateWrite } from "./private-storage.js";

export type ConnectionProvider = "openai" | "chatgpt" | "brave" | "gmail" | "tavily" | "agentmail";
type Outcome = "verified" | "unavailable" | "rejected";
const sources = ["Model access", "Model response", "Token count", "Search request", "Mailbox access", "Inbox poll", "Mail request", "Mail send", "Business tools"] as const;
type Source = typeof sources[number];
const defaultSource: Record<ConnectionProvider, Source> = {
  openai: "Model access", chatgpt: "Model access", brave: "Search request", tavily: "Search request",
  gmail: "Mailbox access", agentmail: "Inbox poll",
};

export type ConnectionStatus = {
  state: Outcome | "expired" | "unverified" | "stale";
  lastSuccessAt: number | null;
  checkedAt: number | null;
  source: Source | null;
};

// One normal inbox polling cycle. This diagnostic window never schedules work or grants access.
const freshnessMs = 15 * 60_000;

export function accessRejected(status: number) {
  return status === 401 || status === 403;
}

export function connectionEvidence(provider: ConnectionProvider, ...identity: string[]) {
  const file = `health-${provider}.json`;
  const fingerprint = createHash("sha256").update(JSON.stringify(identity)).digest("hex");

  function read(): { lastSuccessAt: number | null; checkedAt: number; source: Source; outcome: Outcome } | undefined {
    const raw = privateRead(file);
    if (raw === undefined) return;
    const record: unknown = JSON.parse(raw);
    if (!record || typeof record !== "object" || !("fingerprint" in record) ||
        !("lastSuccessAt" in record) || !("outcome" in record) || !("checkedAt" in record) ||
        !("source" in record)) throw new Error("Invalid connection evidence.");
    if (record.fingerprint !== fingerprint) return;
    const { lastSuccessAt, outcome, checkedAt } = record;
    const source = sources.find(value => value === record.source);
    if (!source || typeof checkedAt !== "number" || !Number.isSafeInteger(checkedAt) || checkedAt <= 0 ||
        checkedAt > Date.now() || (outcome !== "verified" && outcome !== "unavailable" && outcome !== "rejected") ||
        (outcome === "verified" && lastSuccessAt !== checkedAt) ||
        (lastSuccessAt !== null && (typeof lastSuccessAt !== "number" || !Number.isSafeInteger(lastSuccessAt) ||
          lastSuccessAt <= 0 || lastSuccessAt > checkedAt))) throw new Error("Invalid connection evidence.");
    return { lastSuccessAt, outcome, checkedAt, source };
  }

  function record(outcome: Outcome, source = defaultSource[provider]) {
    try {
      const checkedAt = Date.now();
      const lastSuccessAt = outcome === "verified" ? checkedAt : read()?.lastSuccessAt ?? null;
      privateWrite(file, JSON.stringify({ fingerprint, lastSuccessAt, outcome, checkedAt, source }));
    } catch {
      // Diagnostic storage must never turn an accepted provider operation into a retry.
    }
  }

  function status(expired = false): ConnectionStatus {
    const evidence = read();
    const lastSuccessAt = evidence?.lastSuccessAt ?? null;
    const state = expired ? "expired" : !evidence ? "unverified"
      : evidence.outcome !== "verified" ? evidence.outcome
      : !lastSuccessAt ? "unverified" : Date.now() - lastSuccessAt >= freshnessMs ? "stale" : "verified";
    return { state, lastSuccessAt, source: evidence?.source ?? null, checkedAt: evidence?.checkedAt ?? null };
  }

  return { record, status };
}
