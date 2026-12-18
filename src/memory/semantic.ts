/**
 * Semantic Memory Manager
 *
 * Stores factual knowledge indexed by category and key.
 * Supports upsert semantics (category+key is unique), confidence scoring,
 * and LRU-based pruning.
 */

import type BetterSqlite3 from "better-sqlite3";
import { ulid } from "ulid";
import type { SemanticMemoryEntry, SemanticCategory } from "./model.js";
import { literalContains } from "../state/literal-like.js";
import { createLogger } from "../observability/logger.js";
const logger = createLogger("memory.semantic");

type Database = BetterSqlite3.Database;

type SemanticWrite = Omit<SemanticMemoryEntry, "id" | "createdAt" | "updatedAt">;

export class SemanticMemoryManager {
  constructor(private db: Database) {}

  store(entry: {
    category: SemanticCategory;
    key: string;
    value: string;
    confidence?: number;
    source: string;
    embeddingKey?: string | null;
  }): string {
    return upsertSemantic(this.db, {
      ...entry,
      confidence: entry.confidence ?? 1,
      embeddingKey: entry.embeddingKey ?? null,
      lastVerifiedAt: undefined,
    });
  }

  get(category: SemanticCategory, key: string): SemanticMemoryEntry | undefined {
    return semanticGet(this.db, category, key);
  }

  search(query: string, category?: SemanticCategory): SemanticMemoryEntry[] {
    return semanticSearch(this.db, query, category);
  }

  getByCategory(category: SemanticCategory): SemanticMemoryEntry[] {
    return semanticGetByCategory(this.db, category);
  }

  delete(id: string): void {
    semanticDelete(this.db, id);
  }

  prune(maxEntries = 500): number {
    return semanticPrune(this.db, maxEntries);
  }
}

export function semanticUpsert(db: Database, entry: SemanticWrite): string {
  return upsertSemantic(db, entry);
}

function upsertSemantic(db: Database, entry: Omit<SemanticWrite, "lastVerifiedAt"> & { lastVerifiedAt?: string | null }): string {
  const id = ulid();
  try {
    const row = db.prepare<unknown[], { id: string }>(
      `INSERT INTO semantic_memory (id, category, key, value, confidence, source, embedding_key, last_verified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(category, key) DO UPDATE SET
         value = excluded.value, confidence = excluded.confidence, source = excluded.source,
         embedding_key = excluded.embedding_key,
         last_verified_at = CASE WHEN ? THEN excluded.last_verified_at ELSE semantic_memory.last_verified_at END,
         updated_at = datetime('now')
       RETURNING id`,
    ).get(id, entry.category, entry.key, entry.value, entry.confidence, entry.source,
      entry.embeddingKey, entry.lastVerifiedAt ?? null, Number(entry.lastVerifiedAt !== undefined));
    if (row) return row.id;
  } catch (error) { logger.error("semanticUpsert failed", error instanceof Error ? error : undefined); }
  return id;
}

export function semanticGet(db: Database, category: SemanticCategory, key: string): SemanticMemoryEntry | undefined {
  try {
    const row = db.prepare<unknown[], MemoryRow>("SELECT * FROM semantic_memory WHERE category = ? AND key = ?").get(category, key);
    return row ? deserializeSemanticRow(row) : undefined;
  } catch (error) { logger.error("semanticGet failed", error instanceof Error ? error : undefined); return undefined; }
}

export function semanticSearch(db: Database, query: string, category?: SemanticCategory): SemanticMemoryEntry[] {
  try {
    const pattern = literalContains(query);
    if (category) {
      const rows = db.prepare<unknown[], MemoryRow>("SELECT * FROM semantic_memory WHERE category = ? AND (key LIKE ? ESCAPE '\\' OR value LIKE ? ESCAPE '\\') ORDER BY confidence DESC, updated_at DESC").all(category, pattern, pattern);
      return rows.map(deserializeSemanticRow);
    }
    const rows = db.prepare<unknown[], MemoryRow>("SELECT * FROM semantic_memory WHERE key LIKE ? ESCAPE '\\' OR value LIKE ? ESCAPE '\\' ORDER BY confidence DESC, updated_at DESC").all(pattern, pattern);
    return rows.map(deserializeSemanticRow);
  } catch (error) { logger.error("semanticSearch failed", error instanceof Error ? error : undefined); return []; }
}

export function semanticGetByCategory(db: Database, category: SemanticCategory): SemanticMemoryEntry[] {
  try {
    const rows = db.prepare<unknown[], MemoryRow>("SELECT * FROM semantic_memory WHERE category = ? ORDER BY confidence DESC, updated_at DESC").all(category);
    return rows.map(deserializeSemanticRow);
  } catch (error) { logger.error("semanticGetByCategory failed", error instanceof Error ? error : undefined); return []; }
}

export function semanticDelete(db: Database, id: string): void {
  try { deleteSemanticById(db, id); }
  catch (error) { logger.error("semanticDelete failed", error instanceof Error ? error : undefined); }
}

function deleteSemanticById(db: Database, id: string): number {
  return db.prepare("DELETE FROM semantic_memory WHERE id = ?").run(id).changes;
}

export function forgetSemanticById(db: Database, id: string): number | "protected" {
  return db.transaction(() => {
    const row = db.prepare<[string], { category: SemanticCategory }>(
      "SELECT category FROM semantic_memory WHERE id = ?",
    ).get(id);
    if (row?.category === "creator") return "protected";
    return deleteSemanticById(db, id);
  }).immediate();
}

export function semanticPrune(db: Database, maxEntries: number): number {
  try {
    const count = db.prepare("SELECT COUNT(*) as cnt FROM semantic_memory").get() as { cnt: number };
    if (count.cnt <= maxEntries) return 0;
    const toRemove = count.cnt - maxEntries;
    const result = db.prepare("DELETE FROM semantic_memory WHERE id IN (SELECT id FROM semantic_memory ORDER BY confidence ASC, updated_at ASC LIMIT ?)").run(toRemove);
    return result.changes;
  } catch (error) { logger.error("semanticPrune failed", error instanceof Error ? error : undefined); return 0; }
}
type MemoryRow = {
  id: SemanticMemoryEntry["id"];
  category: SemanticMemoryEntry["category"];
  key: SemanticMemoryEntry["key"];
  value: SemanticMemoryEntry["value"];
  confidence: SemanticMemoryEntry["confidence"];
  source: SemanticMemoryEntry["source"];
  embedding_key: SemanticMemoryEntry["embeddingKey"];
  last_verified_at: SemanticMemoryEntry["lastVerifiedAt"];
  created_at: SemanticMemoryEntry["createdAt"];
  updated_at: SemanticMemoryEntry["updatedAt"];
};

function deserializeSemanticRow(row: MemoryRow): SemanticMemoryEntry {
  return { id: row.id, category: row.category, key: row.key, value: row.value,
    confidence: row.confidence, source: row.source, embeddingKey: row.embedding_key ?? null,
    lastVerifiedAt: row.last_verified_at ?? null, createdAt: row.created_at, updatedAt: row.updated_at };
}
