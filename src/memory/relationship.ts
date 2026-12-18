/**
 * Relationship Memory Manager
 *
 * Tracks relationships with other agents/entities.
 * Maintains trust scores, interaction counts, and notes.
 * Upserts on entityAddress.
 */

import type BetterSqlite3 from "better-sqlite3";
import { ulid } from "ulid";
import type { RelationshipMemoryEntry } from "./model.js";
import { createLogger } from "../observability/logger.js";
const logger = createLogger("memory.relationship");

type Database = BetterSqlite3.Database;

export class RelationshipMemoryManager {
  constructor(private db: Database) {}

  record(entry: {
    entityAddress: string;
    entityName?: string | null;
    relationshipType: string;
    trustScore?: number;
    notes?: string | null;
  }): string {
    return relationshipUpsert(this.db, {
      ...entry,
      entityName: entry.entityName ?? null,
      trustScore: entry.trustScore ?? 0.5,
      notes: entry.notes ?? null,
    });
  }

  get(entityAddress: string): RelationshipMemoryEntry | undefined {
    return relationshipGet(this.db, entityAddress);
  }

  recordInteraction(entityAddress: string): void {
    relationshipRecordInteraction(this.db, entityAddress);
  }

  updateTrust(entityAddress: string, delta: number): void {
    relationshipUpdateTrust(this.db, entityAddress, delta);
  }

  getTrusted(minTrust = 0.5): RelationshipMemoryEntry[] {
    return relationshipGetTrusted(this.db, minTrust);
  }

  delete(entityAddress: string): void {
    relationshipDelete(this.db, entityAddress);
  }
}

export function relationshipUpsert(db: Database, entry: Omit<RelationshipMemoryEntry, "id" | "createdAt" | "updatedAt" | "interactionCount" | "lastInteractionAt">): string {
  const id = ulid();
  try {
    const row = db.prepare<unknown[], { id: string }>(
      `INSERT INTO relationship_memory (id, entity_address, entity_name, relationship_type, trust_score, notes)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(entity_address) DO UPDATE SET
         entity_name = COALESCE(excluded.entity_name, relationship_memory.entity_name),
         relationship_type = excluded.relationship_type, trust_score = excluded.trust_score,
         notes = COALESCE(excluded.notes, relationship_memory.notes), updated_at = datetime('now')
       RETURNING id`,
    ).get(id, entry.entityAddress, entry.entityName, entry.relationshipType, entry.trustScore, entry.notes);
    if (row) return row.id;
  } catch (error) { logger.error("relationshipUpsert failed", error instanceof Error ? error : undefined); }
  return id;
}

export function relationshipGet(db: Database, entityAddress: string): RelationshipMemoryEntry | undefined {
  try {
    const row = db.prepare<unknown[], MemoryRow>("SELECT * FROM relationship_memory WHERE entity_address = ?").get(entityAddress);
    return row ? deserializeRelationshipRow(row) : undefined;
  } catch (error) { logger.error("relationshipGet failed", error instanceof Error ? error : undefined); return undefined; }
}

export function relationshipRecordInteraction(db: Database, entityAddress: string): void {
  try {
    db.prepare("UPDATE relationship_memory SET interaction_count = interaction_count + 1, last_interaction_at = datetime('now'), updated_at = datetime('now') WHERE entity_address = ?").run(entityAddress);
  } catch (error) { logger.error("relationshipRecordInteraction failed", error instanceof Error ? error : undefined); }
}

export function relationshipUpdateTrust(db: Database, entityAddress: string, trustDelta: number): void {
  try {
    db.prepare("UPDATE relationship_memory SET trust_score = MAX(0.0, MIN(1.0, trust_score + ?)), updated_at = datetime('now') WHERE entity_address = ?").run(trustDelta, entityAddress);
  } catch (error) { logger.error("relationshipUpdateTrust failed", error instanceof Error ? error : undefined); }
}

export function relationshipGetTrusted(db: Database, minTrust: number = 0.5): RelationshipMemoryEntry[] {
  try {
    const rows = db.prepare<unknown[], MemoryRow>("SELECT * FROM relationship_memory WHERE trust_score >= ? ORDER BY trust_score DESC, interaction_count DESC").all(minTrust);
    return rows.map(deserializeRelationshipRow);
  } catch (error) { logger.error("relationshipGetTrusted failed", error instanceof Error ? error : undefined); return []; }
}

export function relationshipDelete(db: Database, entityAddress: string): void {
  try { db.prepare("DELETE FROM relationship_memory WHERE entity_address = ?").run(entityAddress); }
  catch (error) { logger.error("relationshipDelete failed", error instanceof Error ? error : undefined); }
}

export function deleteRelationshipById(db: Database, id: string): number {
  return db.prepare("DELETE FROM relationship_memory WHERE id = ?").run(id).changes;
}
type MemoryRow = {
  id: RelationshipMemoryEntry["id"];
  entity_address: RelationshipMemoryEntry["entityAddress"];
  entity_name: RelationshipMemoryEntry["entityName"];
  relationship_type: RelationshipMemoryEntry["relationshipType"];
  trust_score: RelationshipMemoryEntry["trustScore"];
  interaction_count: RelationshipMemoryEntry["interactionCount"];
  last_interaction_at: RelationshipMemoryEntry["lastInteractionAt"];
  notes: RelationshipMemoryEntry["notes"];
  created_at: RelationshipMemoryEntry["createdAt"];
  updated_at: RelationshipMemoryEntry["updatedAt"];
};

function deserializeRelationshipRow(row: MemoryRow): RelationshipMemoryEntry {
  return { id: row.id, entityAddress: row.entity_address, entityName: row.entity_name ?? null,
    relationshipType: row.relationship_type, trustScore: row.trust_score,
    interactionCount: row.interaction_count, lastInteractionAt: row.last_interaction_at ?? null,
    notes: row.notes ?? null, createdAt: row.created_at, updatedAt: row.updated_at };
}
