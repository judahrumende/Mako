/**
 * Working Memory Manager
 *
 * Session-scoped memory for current goals, observations, plans, and reflections.
 * Entries are prioritized and pruned when over budget.
 */

import type BetterSqlite3 from "better-sqlite3";
import { ulid } from "ulid";
import type { WorkingMemoryEntry, WorkingMemoryType } from "./model.js";
import { estimateTokens } from "./token-counter.js";
import { createLogger } from "../observability/logger.js";
const logger = createLogger("memory.working");

type Database = BetterSqlite3.Database;

type WorkingMemoryUpdate = Partial<Pick<WorkingMemoryEntry, "content" | "contentType" | "priority" | "expiresAt">>;

export class WorkingMemoryManager {
  constructor(private db: Database) {}

  add(entry: {
    sessionId: string;
    content: string;
    contentType: WorkingMemoryType;
    priority?: number;
    expiresAt?: string | null;
    sourceTurn?: string | null;
  }): string {
    return wmInsert(this.db, {
      ...entry,
      tokenCount: estimateTokens(entry.content),
      priority: entry.priority ?? 0.5,
      expiresAt: entry.expiresAt ?? null,
      sourceTurn: entry.sourceTurn ?? null,
    });
  }

  getBySession(sessionId: string): WorkingMemoryEntry[] {
    return wmGetBySession(this.db, sessionId);
  }

  update(id: string, { content, contentType, priority, expiresAt }: WorkingMemoryUpdate): void {
    wmUpdate(this.db, id, {
      content, contentType, priority, expiresAt,
      tokenCount: content === undefined ? undefined : estimateTokens(content),
    });
  }

  delete(id: string): void {
    wmDelete(this.db, id);
  }

  prune(sessionId: string, maxEntries = 20): number {
    return maxEntries < 0 ? 0 : wmPrune(this.db, sessionId, maxEntries);
  }

  clearExpired(): number {
    return wmClearExpired(this.db);
  }
}

export function wmInsert(db: Database, entry: Omit<WorkingMemoryEntry, "id" | "createdAt">): string {
  const id = ulid();
  try {
    db.prepare(
      `INSERT INTO working_memory (id, session_id, content, content_type, priority, token_count, expires_at, source_turn)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, entry.sessionId, entry.content, entry.contentType, entry.priority, entry.tokenCount, entry.expiresAt, entry.sourceTurn);
  } catch (error) {
    logger.error("wmInsert failed", error instanceof Error ? error : undefined);
  }
  return id;
}

export function wmGetBySession(db: Database, sessionId: string): WorkingMemoryEntry[] {
  try {
    const rows = db.prepare<unknown[], MemoryRow>("SELECT * FROM working_memory WHERE session_id = ? ORDER BY priority DESC, created_at DESC").all(sessionId);
    return rows.map(deserializeWorkingMemoryRow);
  } catch (error) {
    logger.error("wmGetBySession failed", error instanceof Error ? error : undefined);
    return [];
  }
}

export function wmUpdate(db: Database, id: string, updates: Partial<WorkingMemoryEntry>): void {
  const fields = [
    ["content", "content"],
    ["priority", "priority"],
    ["expiresAt", "expires_at"],
    ["contentType", "content_type"],
    ["tokenCount", "token_count"],
  ] as const satisfies readonly (readonly [keyof WorkingMemoryUpdate | "tokenCount", string])[];
  const setClauses: string[] = [];
  const params: unknown[] = [];
  for (const [field, column] of fields) {
    if (updates[field] === undefined) continue;
    setClauses.push(`${column} = ?`);
    params.push(updates[field]);
  }
  if (setClauses.length === 0) return;
  params.push(id);
  try {
    db.prepare(`UPDATE working_memory SET ${setClauses.join(", ")} WHERE id = ?`).run(...params);
  } catch (error) {
    logger.error("wmUpdate failed", error instanceof Error ? error : undefined);
  }
}

export function wmDelete(db: Database, id: string): void {
  try { deleteWorkingById(db, id); }
  catch (error) { logger.error("wmDelete failed", error instanceof Error ? error : undefined); }
}

export function deleteWorkingById(db: Database, id: string): number {
  return db.prepare("DELETE FROM working_memory WHERE id = ?").run(id).changes;
}

export function wmPrune(db: Database, sessionId: string, maxEntries: number): number {
  try {
    const count = db.prepare("SELECT COUNT(*) as cnt FROM working_memory WHERE session_id = ?").get(sessionId) as { cnt: number };
    if (count.cnt <= maxEntries) return 0;
    const toRemove = count.cnt - maxEntries;
    const result = db.prepare(
      "DELETE FROM working_memory WHERE id IN (SELECT id FROM working_memory WHERE session_id = ? ORDER BY priority ASC, created_at ASC LIMIT ?)",
    ).run(sessionId, toRemove);
    return result.changes;
  } catch (error) { logger.error("wmPrune failed", error instanceof Error ? error : undefined); return 0; }
}

export function wmClearExpired(db: Database): number {
  try {
    const result = db.prepare("DELETE FROM working_memory WHERE expires_at IS NOT NULL AND expires_at < datetime('now')").run();
    return result.changes;
  } catch (error) { logger.error("wmClearExpired failed", error instanceof Error ? error : undefined); return 0; }
}

type MemoryRow = {
  id: WorkingMemoryEntry["id"];
  session_id: WorkingMemoryEntry["sessionId"];
  content: WorkingMemoryEntry["content"];
  content_type: WorkingMemoryEntry["contentType"];
  priority: WorkingMemoryEntry["priority"];
  token_count: WorkingMemoryEntry["tokenCount"];
  expires_at: WorkingMemoryEntry["expiresAt"];
  source_turn: WorkingMemoryEntry["sourceTurn"];
  created_at: WorkingMemoryEntry["createdAt"];
};

function deserializeWorkingMemoryRow(row: MemoryRow): WorkingMemoryEntry {
  return { id: row.id, sessionId: row.session_id, content: row.content, contentType: row.content_type,
    priority: row.priority, tokenCount: row.token_count, expiresAt: row.expires_at ?? null,
    sourceTurn: row.source_turn ?? null, createdAt: row.created_at };
}
