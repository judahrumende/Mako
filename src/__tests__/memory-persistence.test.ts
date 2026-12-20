import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createDatabase,
  episodicInsert, episodicSearch, episodicPrune,
  proceduralUpsert, proceduralSearch, proceduralGet,
  relationshipUpsert, relationshipGet,
  semanticUpsert, semanticGet, semanticSearch, semanticPrune,
  wmInsert, wmUpdate, wmGetBySession, wmPrune, wmClearExpired,
  sessionSummaryGet, sessionSummaryInsert,
} from "../state/database.js";
import { WorkingMemoryManager } from "../memory/working.js";
import { EpisodicMemoryManager } from "../memory/episodic.js";
import { SemanticMemoryManager } from "../memory/semantic.js";
import { ProceduralMemoryManager } from "../memory/procedural.js";
import { RelationshipMemoryManager } from "../memory/relationship.js";
import { MemoryIngestionPipeline } from "../memory/ingestion.js";
import { MemoryRetriever } from "../memory/retrieval.js";
import { EventStream } from "../memory/event-stream.js";
import { KnowledgeStore } from "../memory/knowledge-store.js";
import { estimateTokens } from "../agent/context.js";
import type { AgentTurn, ToolCallResult } from "../types.js";

let conn: ReturnType<typeof createDatabase>;
beforeEach(() => { conn = createDatabase(":memory:"); });
afterEach(() => conn.close());

it("shares working-memory rows while preserving explicit and estimated token counts", () => {
  const db = conn.raw, working = new WorkingMemoryManager(db);
  const id = wmInsert(db, {
    sessionId: "session", content: "A", contentType: "note", tokenCount: 7,
    priority: 0.5, expiresAt: null, sourceTurn: null,
  });
  const content = "A longer note with enough text to change its token count. ".repeat(20);
  wmUpdate(db, id, { content, sessionId: "ignored" });
  expect(working.getBySession("session")).toMatchObject([{ id, content, tokenCount: 7, sourceTurn: null, expiresAt: null }]);
  working.update(id, { content });
  expect(wmGetBySession(db, "session")[0]).toMatchObject({ id, tokenCount: estimateTokens(content) });
  wmUpdate(db, id, { tokenCount: 123 });
  working.update(id, { priority: 1 });
  expect(working.getBySession("session")[0]).toMatchObject({ id, tokenCount: 123, priority: 1 });

  const low = working.add({ sessionId: "session", content: "low", contentType: "note", priority: 0 });
  const other = working.add({ sessionId: "other", content: "other", contentType: "note", expiresAt: "2000-01-01 00:00:00" });
  expect(wmPrune(db, "session", 1)).toBe(1);
  expect(working.getBySession("session").map(entry => entry.id)).toEqual([id]);
  expect(working.getBySession("other").map(entry => entry.id)).toEqual([other]);
  expect(wmClearExpired(db)).toBe(1);
  expect(working.getBySession("other")).toEqual([]);
  expect(wmGetBySession(db, "session").map(entry => entry.id)).not.toContain(low);
});

it("returns the persisted semantic identity and retains verification unless explicitly replaced", () => {
  const db = conn.raw, semantic = new SemanticMemoryManager(db);
  const entry = {
    category: "domain" as const, key: "supplier", value: "first", confidence: 0.7,
    source: "test", embeddingKey: "embed", lastVerifiedAt: "2026-01-01",
  };
  const id = semanticUpsert(db, entry);
  const original = semanticGet(db, entry.category, entry.key);
  expect(original).toMatchObject({ id, ...entry });
  expect(semantic.store({ category: entry.category, key: entry.key, value: "second", source: "manager" })).toBe(id);
  expect(semanticGet(db, entry.category, entry.key)).toMatchObject({
    id, value: "second", confidence: 1, source: "manager", embeddingKey: null, lastVerifiedAt: entry.lastVerifiedAt,
    createdAt: original?.createdAt,
  });
  expect(semanticUpsert(db, { ...entry, value: "third", lastVerifiedAt: null })).toBe(id);
  expect(semantic.get(entry.category, entry.key)).toMatchObject({ id, value: "third", lastVerifiedAt: null });
  semantic.store({ category: "domain", key: "low", value: "prune", source: "test", confidence: 0.1 });
  expect(semanticPrune(db, 1)).toBe(1);
  expect(semantic.getByCategory(entry.category).map(entry => entry.id)).toEqual([id]);
});

it("matches literal percent, underscore and backslash through either API", () => {
  const db = conn.raw;
  const episodic = new EpisodicMemoryManager(db), semantic = new SemanticMemoryManager(db);
  const procedural = new ProceduralMemoryManager(db);
  const literal = String.raw`folder\name_%`;
  const other = "foldername_X";
  const eventId = episodicInsert(db, {
    sessionId: "s", eventType: "note", summary: literal, detail: null, outcome: null,
    importance: 1, embeddingKey: null, tokenCount: 99, classification: "maintenance",
  });
  episodic.record({ sessionId: "s", eventType: "note", summary: other });
  const factId = semantic.store({ category: "domain", key: literal, value: literal, source: "test" });
  semantic.store({ category: "domain", key: other, value: other, source: "test" });
  const procedureId = proceduralUpsert(db, { name: literal, description: literal, steps: [] });
  procedural.save({ name: other, description: other, steps: [] });

  expect(episodicSearch(db, literal).map(row => row.id)).toEqual([eventId]);
  expect(episodic.search(literal)).toEqual(episodicSearch(db, literal));
  expect(episodic.search(literal)[0]).toMatchObject({ tokenCount: 99, detail: null, outcome: null, embeddingKey: null });
  expect(semanticSearch(db, literal, "domain").map(row => row.id)).toEqual([factId]);
  expect(semantic.search(literal, "domain")).toEqual(semanticSearch(db, literal, "domain"));
  expect(proceduralSearch(db, literal).map(row => row.id)).toEqual([procedureId]);
  expect(procedural.search(literal)).toEqual(proceduralSearch(db, literal));

  db.prepare("UPDATE episodic_memory SET created_at = '2000-01-01 00:00:00' WHERE id = ?").run(eventId);
  expect(episodicPrune(db, 30)).toBe(1);
  expect(episodic.search(literal)).toEqual([]);
});

it("preserves stored procedure and relationship identities, counts, and nullable fields", () => {
  const db = conn.raw, procedural = new ProceduralMemoryManager(db), relationships = new RelationshipMemoryManager(db);
  const procedure = { name: "review", description: "Review note", steps: [] };
  const id = procedural.save(procedure);
  procedural.recordOutcome(procedure.name, true);
  expect(proceduralUpsert(db, { ...procedure, description: "Updated" })).toBe(id);
  expect(procedural.get(procedure.name)).toMatchObject({ id, description: "Updated", successCount: 1, failureCount: 0 });
  db.prepare("UPDATE procedural_memory SET steps = ? WHERE id = ?").run("{invalid JSON", id);
  expect(procedural.get(procedure.name)?.steps).toEqual([]);
  expect(proceduralGet(db, procedure.name)?.steps).toEqual([]);
  db.prepare("UPDATE procedural_memory SET steps = '' WHERE id = ?").run(id);
  expect(procedural.get(procedure.name)?.steps).toEqual([]);
  expect(proceduralGet(db, procedure.name)?.steps).toEqual([]);
  db.prepare("UPDATE procedural_memory SET steps = 'null' WHERE id = ?").run(id);
  expect(procedural.get(procedure.name)?.steps).toEqual([]);
  expect(proceduralGet(db, procedure.name)?.steps).toEqual([]);

  const relationship = { entityAddress: "peer", entityName: "Peer", relationshipType: "partner", trustScore: 0.4, notes: "Existing note" };
  const peerId = relationshipUpsert(db, relationship);
  relationships.recordInteraction(relationship.entityAddress);
  expect(relationships.record({ entityAddress: relationship.entityAddress, relationshipType: "supplier" })).toBe(peerId);
  relationships.updateTrust(relationship.entityAddress, 0.2);
  expect(relationshipGet(db, relationship.entityAddress)).toMatchObject({
    id: peerId, entityName: "Peer", relationshipType: "supplier", trustScore: 0.7,
    notes: "Existing note", interactionCount: 1,
  });

  const summaryId = sessionSummaryInsert(db, {
    sessionId: "session", summary: "Saved summary", keyDecisions: ["decision"], toolsUsed: [], outcomes: [],
    turnCount: 1, totalTokens: 100, totalCostCents: 0,
  });
  db.prepare("UPDATE session_summaries SET tools_used = ?, outcomes = 'null' WHERE id = ?").run("invalid", summaryId);
  expect(sessionSummaryGet(db, "session")).toMatchObject({ id: summaryId, keyDecisions: ["decision"], toolsUsed: [], outcomes: [] });
});

it("writes historical market records and contradictions without substituting historical records for five-tier recall", () => {
  const db = conn.raw, pipeline = new MemoryIngestionPipeline(db);
  const turn: AgentTurn = {
    id: "turn", timestamp: "2026-12-11T00:00:00Z", state: "running", thinking: "Inspect supplier note.",
    toolCalls: [], tokenUsage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }, costCents: 0,
  };
  const call = (result: string): ToolCallResult => ({ id: "tool", name: "read_file", arguments: {}, result, durationMs: 0 });
  pipeline.ingest("session", turn, [call("paper: price $12")]);
  const knowledge = new KnowledgeStore(db), events = new EventStream(db);
  const saved = knowledge.getByCategory("financial");
  expect(saved).toMatchObject([{ key: "pricing:paper", content: "paper: price $12" }]);
  expect(events.getByType("market_signal")).toHaveLength(1);
  pipeline.ingest("session", turn, [call("paper: price $12")]);
  expect(knowledge.getByCategory("financial").map(row => row.id)).toEqual(saved.map(row => row.id));
  pipeline.ingest("session", turn, [call("paper: price $14")]);
  expect(knowledge.getByCategory("financial")).toMatchObject([{ id: saved[0].id, content: "paper: price $12" }]);
  expect(events.getByType("knowledge")).toMatchObject([{ content: expect.stringContaining("CONTRADICTION") }]);
  expect(events.getByType("market_signal")).toHaveLength(3);
  const recall = new MemoryRetriever(db).retrieve("session", "paper");
  expect(recall.episodicMemory).toHaveLength(3);
  expect(Object.keys(recall).sort()).toEqual([
    "workingMemory", "episodicMemory", "semanticMemory", "proceduralMemory", "relationships", "totalTokens",
  ].sort());
});
