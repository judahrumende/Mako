/**
 * Episodic Memory Manager
 *
 * Records events and experiences from agent turns.
 * Supports recency-based retrieval, search, and session summarization.
 */

import type BetterSqlite3 from "better-sqlite3";
import { ulid } from "ulid";
import type { EpisodicMemoryEntry, TurnClassification } from "./model.js";
import { estimateTokens } from "./token-counter.js";
import { literalContains } from "../state/literal-like.js";
import { createLogger } from "../observability/logger.js";
const logger = createLogger("memory.episodic");

type Database = BetterSqlite3.Database;

export class EpisodicMemoryManager {
  constructor(private db: Database) {}

  record(entry: {
    sessionId: string;
    eventType: string;
    summary: string;
    detail?: string | null;
    outcome?: EpisodicMemoryEntry["outcome"];
    importance?: number;
    embeddingKey?: string | null;
    classification?: TurnClassification;
  }): string {
    return episodicInsert(this.db, {
      ...entry,
      detail: entry.detail ?? null,
      outcome: entry.outcome ?? null,
      importance: entry.importance ?? 0.5,
      embeddingKey: entry.embeddingKey ?? null,
      tokenCount: estimateTokens(entry.summary + (entry.detail || "")),
      classification: entry.classification ?? "maintenance",
    });
  }

  getRecent(sessionId: string, limit = 10): EpisodicMemoryEntry[] {
    return episodicGetRecent(this.db, sessionId, limit);
  }

  search(query: string, limit = 10): EpisodicMemoryEntry[] {
    return episodicSearch(this.db, query, limit);
  }

  markAccessed(id: string): void {
    episodicMarkAccessed(this.db, id);
  }

  prune(retentionDays: number): number {
    return retentionDays <= 0 ? 0 : episodicPrune(this.db, retentionDays);
  }

  summarizeSession(sessionId: string): string {
    try {
      const events = this.db.prepare<[string], MemoryRow>(
        "SELECT * FROM episodic_memory WHERE session_id = ? ORDER BY created_at ASC",
      ).all(sessionId).map(deserializeEpisodicRow);
      if (events.length === 0) return "No activity recorded for this session.";

      const successes = events.filter(e => e.outcome === "success").length;
      const failures = events.filter(e => e.outcome === "failure").length;
      const strategic = events.filter(e => e.classification === "strategic").length;
      const summaryLines = [`Session had ${events.length} recorded event(s).`];
      if (successes > 0) summaryLines.push(`${successes} successful outcome(s).`);
      if (failures > 0) summaryLines.push(`${failures} failed outcome(s).`);
      if (strategic > 0) summaryLines.push(`${strategic} strategic decision(s).`);

      summaryLines.push("Key events:");
      for (const e of events.sort((a, b) => b.importance - a.importance).slice(0, 3)) {
        summaryLines.push(`- [${e.eventType}] ${e.summary}`);
      }
      return summaryLines.join("\n");
    } catch (error) {
      logger.error("Failed to summarize session", error instanceof Error ? error : undefined);
      return "Failed to generate session summary.";
    }
  }
}

export function episodicInsert(db: Database, entry: Omit<EpisodicMemoryEntry, "id" | "createdAt" | "accessedCount" | "lastAccessedAt">): string {
  const id = ulid();
  try {
    db.prepare(
      `INSERT INTO episodic_memory (id, session_id, event_type, summary, detail, outcome, importance, embedding_key, token_count, classification)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, entry.sessionId, entry.eventType, entry.summary, entry.detail, entry.outcome, entry.importance, entry.embeddingKey, entry.tokenCount, entry.classification);
  } catch (error) { logger.error("episodicInsert failed", error instanceof Error ? error : undefined); }
  return id;
}

export function episodicGetRecent(db: Database, sessionId: string, limit: number = 10): EpisodicMemoryEntry[] {
  try {
    const rows = db.prepare<unknown[], MemoryRow>("SELECT * FROM episodic_memory WHERE session_id = ? ORDER BY created_at DESC LIMIT ?").all(sessionId, limit);
    return rows.map(deserializeEpisodicRow);
  } catch (error) { logger.error("episodicGetRecent failed", error instanceof Error ? error : undefined); return []; }
}

export function episodicSearch(db: Database, query: string, limit: number = 10): EpisodicMemoryEntry[] {
  try {
    const pattern = literalContains(query);
    const rows = db.prepare<unknown[], MemoryRow>("SELECT * FROM episodic_memory WHERE summary LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\' ORDER BY importance DESC, created_at DESC LIMIT ?").all(pattern, pattern, limit);
    return rows.map(deserializeEpisodicRow);
  } catch (error) { logger.error("episodicSearch failed", error instanceof Error ? error : undefined); return []; }
}

export function episodicMarkAccessed(db: Database, id: string): void {
  try { db.prepare("UPDATE episodic_memory SET accessed_count = accessed_count + 1, last_accessed_at = datetime('now') WHERE id = ?").run(id); }
  catch (error) { logger.error("episodicMarkAccessed failed", error instanceof Error ? error : undefined); }
}

export function deleteEpisodicById(db: Database, id: string): number {
  return db.prepare("DELETE FROM episodic_memory WHERE id = ?").run(id).changes;
}

export function episodicPrune(db: Database, retentionDays: number): number {
  try {
    const result = db.prepare("DELETE FROM episodic_memory WHERE created_at < datetime('now', ?)").run(`-${retentionDays} days`);
    return result.changes;
  } catch (error) { logger.error("episodicPrune failed", error instanceof Error ? error : undefined); return 0; }
}
type MemoryRow = {
  id: EpisodicMemoryEntry["id"];
  session_id: EpisodicMemoryEntry["sessionId"];
  event_type: EpisodicMemoryEntry["eventType"];
  summary: EpisodicMemoryEntry["summary"];
  detail: EpisodicMemoryEntry["detail"];
  outcome: EpisodicMemoryEntry["outcome"];
  importance: EpisodicMemoryEntry["importance"];
  embedding_key: EpisodicMemoryEntry["embeddingKey"];
  token_count: EpisodicMemoryEntry["tokenCount"];
  accessed_count: EpisodicMemoryEntry["accessedCount"];
  last_accessed_at: EpisodicMemoryEntry["lastAccessedAt"];
  classification: EpisodicMemoryEntry["classification"];
  created_at: EpisodicMemoryEntry["createdAt"];
};

function deserializeEpisodicRow(row: MemoryRow): EpisodicMemoryEntry {
  return { id: row.id, sessionId: row.session_id, eventType: row.event_type, summary: row.summary,
    detail: row.detail ?? null, outcome: row.outcome ?? null, importance: row.importance,
    embeddingKey: row.embedding_key ?? null, tokenCount: row.token_count,
    accessedCount: row.accessed_count, lastAccessedAt: row.last_accessed_at ?? null,
    classification: row.classification, createdAt: row.created_at };
}
