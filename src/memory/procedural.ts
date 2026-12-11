/**
 * Procedural Memory Manager
 *
 * Stores learned procedures (step-by-step instructions) with success/failure tracking.
 * Upserts on procedure name.
 */

import type BetterSqlite3 from "better-sqlite3";
import { ulid } from "ulid";
import type { ProceduralMemoryEntry, ProceduralStep } from "./model.js";
import { literalContains } from "../state/literal-like.js";
import { createLogger } from "../observability/logger.js";
import { parseStoredArray } from "../state/row-json.js";
const logger = createLogger("memory.procedural");

type Database = BetterSqlite3.Database;

export class ProceduralMemoryManager {
  constructor(private db: Database) {}

  save(entry: { name: string; description: string; steps: ProceduralStep[] }): string {
    return proceduralUpsert(this.db, entry);
  }

  get(name: string): ProceduralMemoryEntry | undefined {
    return proceduralGet(this.db, name);
  }

  recordOutcome(name: string, success: boolean): void {
    proceduralRecordOutcome(this.db, name, success);
  }

  search(query: string): ProceduralMemoryEntry[] {
    return proceduralSearch(this.db, query);
  }

  delete(name: string): void {
    proceduralDelete(this.db, name);
  }
}

export function proceduralUpsert(db: Database, entry: Omit<ProceduralMemoryEntry, "id" | "createdAt" | "updatedAt" | "successCount" | "failureCount" | "lastUsedAt">): string {
  const id = ulid();
  try {
    const row = db.prepare<[string, string, string, string], { id: string }>(
      `INSERT INTO procedural_memory (id, name, description, steps) VALUES (?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET description = excluded.description, steps = excluded.steps, updated_at = datetime('now')
       RETURNING id`,
    ).get(id, entry.name, entry.description, JSON.stringify(entry.steps));
    if (row) return row.id;
  } catch (error) { logger.error("proceduralUpsert failed", error instanceof Error ? error : undefined); }
  return id;
}

export function proceduralGet(db: Database, name: string): ProceduralMemoryEntry | undefined {
  try {
    const row = db.prepare<unknown[], MemoryRow>("SELECT * FROM procedural_memory WHERE name = ?").get(name);
    return row ? deserializeProceduralRow(row) : undefined;
  } catch (error) { logger.error("proceduralGet failed", error instanceof Error ? error : undefined); return undefined; }
}

export function proceduralRecordOutcome(db: Database, name: string, success: boolean): void {
  try {
    const col = success ? "success_count" : "failure_count";
    db.prepare(`UPDATE procedural_memory SET ${col} = ${col} + 1, last_used_at = datetime('now'), updated_at = datetime('now') WHERE name = ?`).run(name);
  } catch (error) { logger.error("proceduralRecordOutcome failed", error instanceof Error ? error : undefined); }
}

export function proceduralSearch(db: Database, query: string): ProceduralMemoryEntry[] {
  try {
    const pattern = literalContains(query);
    const rows = db.prepare<unknown[], MemoryRow>("SELECT * FROM procedural_memory WHERE name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' ORDER BY success_count DESC, updated_at DESC").all(pattern, pattern);
    return rows.map(deserializeProceduralRow);
  } catch (error) { logger.error("proceduralSearch failed", error instanceof Error ? error : undefined); return []; }
}

export function proceduralDelete(db: Database, name: string): void {
  try { db.prepare("DELETE FROM procedural_memory WHERE name = ?").run(name); }
  catch (error) { logger.error("proceduralDelete failed", error instanceof Error ? error : undefined); }
}

export function deleteProceduralById(db: Database, id: string): number {
  return db.prepare("DELETE FROM procedural_memory WHERE id = ?").run(id).changes;
}
type MemoryRow = {
  id: ProceduralMemoryEntry["id"];
  name: ProceduralMemoryEntry["name"];
  description: ProceduralMemoryEntry["description"];
  success_count: ProceduralMemoryEntry["successCount"];
  failure_count: ProceduralMemoryEntry["failureCount"];
  last_used_at: ProceduralMemoryEntry["lastUsedAt"];
  created_at: ProceduralMemoryEntry["createdAt"];
  updated_at: ProceduralMemoryEntry["updatedAt"];
  steps: string | null;
};

function deserializeProceduralRow(row: MemoryRow): ProceduralMemoryEntry {
  return { id: row.id, name: row.name, description: row.description,
    steps: parseStoredArray<ProceduralStep>(row.steps, "procedural.steps"),
    successCount: row.success_count, failureCount: row.failure_count,
    lastUsedAt: row.last_used_at ?? null, createdAt: row.created_at, updatedAt: row.updated_at };
}
