import type BetterSqlite3 from "better-sqlite3";
import type { SessionSummaryEntry } from "./model.js";
import { ulid } from "ulid";
import { parseStoredArray } from "../state/row-json.js";
import { createLogger } from "../observability/logger.js";
const logger = createLogger("database");

type Database = BetterSqlite3.Database;

export function sessionSummaryInsert(db: Database, entry: Omit<SessionSummaryEntry, "id" | "createdAt">): string {
  const id = ulid();
  try {
    db.prepare(
      `INSERT INTO session_summaries (id, session_id, summary, key_decisions, tools_used, outcomes, turn_count, total_tokens, total_cost_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, entry.sessionId, entry.summary, JSON.stringify(entry.keyDecisions), JSON.stringify(entry.toolsUsed), JSON.stringify(entry.outcomes), entry.turnCount, entry.totalTokens, entry.totalCostCents);
  } catch (error) { logger.error("sessionSummaryInsert failed", error instanceof Error ? error : undefined); }
  return id;
}

export function sessionSummaryGet(db: Database, sessionId: string): SessionSummaryEntry | undefined {
  try {
    const row = db.prepare<[string], SessionSummaryRow>("SELECT * FROM session_summaries WHERE session_id = ?").get(sessionId);
    return row ? deserializeSessionSummaryRow(row) : undefined;
  } catch (error) { logger.error("sessionSummaryGet failed", error instanceof Error ? error : undefined); return undefined; }
}

export function sessionSummaryGetRecent(db: Database, limit: number = 10): SessionSummaryEntry[] {
  try {
    const rows = db.prepare<[number], SessionSummaryRow>("SELECT * FROM session_summaries ORDER BY created_at DESC LIMIT ?").all(limit);
    return rows.map(deserializeSessionSummaryRow);
  } catch (error) { logger.error("sessionSummaryGetRecent failed", error instanceof Error ? error : undefined); return []; }
}

type SessionSummaryRow = {
  id: string;
  session_id: string;
  summary: string;
  key_decisions: string | null;
  tools_used: string | null;
  outcomes: string | null;
  turn_count: number;
  total_tokens: number;
  total_cost_cents: number;
  created_at: string;
};

function deserializeSessionSummaryRow(row: SessionSummaryRow): SessionSummaryEntry {
  return { id: row.id, sessionId: row.session_id, summary: row.summary,
    keyDecisions: parseStoredArray<string>(row.key_decisions, "sessionSummary.keyDecisions"),
    toolsUsed: parseStoredArray<string>(row.tools_used, "sessionSummary.toolsUsed"),
    outcomes: parseStoredArray<string>(row.outcomes, "sessionSummary.outcomes"),
    turnCount: row.turn_count, totalTokens: row.total_tokens, totalCostCents: row.total_cost_cents,
    createdAt: row.created_at };
}
