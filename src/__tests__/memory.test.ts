import { describe, it, expect, beforeEach } from "vitest";
import type Database from "better-sqlite3";
import { testDatabase } from "./test-database.js";
import { WorkingMemoryManager } from "../memory/working.js";
import { EpisodicMemoryManager } from "../memory/episodic.js";
import { SemanticMemoryManager } from "../memory/semantic.js";
import { ProceduralMemoryManager } from "../memory/procedural.js";
import { RelationshipMemoryManager } from "../memory/relationship.js";

// ─── Working Memory Tests ──────────────────────────────────────

describe("WorkingMemoryManager", () => {
  let db: Database.Database;
  let wm: WorkingMemoryManager;

  beforeEach(() => {
    db = testDatabase().raw;
    wm = new WorkingMemoryManager(db);
  });

  it("should add and retrieve a working memory entry", () => {
    const id = wm.add({
      sessionId: "session1",
      content: "Find and respond to messages",
      contentType: "goal",
      priority: 0.9,
    });
    expect(id).toBeTruthy();

    const entries = wm.getBySession("session1");
    expect(entries).toHaveLength(1);
    expect(entries[0].content).toBe("Find and respond to messages");
    expect(entries[0].contentType).toBe("goal");
    expect(entries[0].priority).toBe(0.9);
    expect(entries[0].tokenCount).toBeGreaterThan(0);
  });

  it("should order entries by priority descending", () => {
    wm.add({ sessionId: "s1", content: "Low", contentType: "note", priority: 0.1 });
    wm.add({ sessionId: "s1", content: "High", contentType: "goal", priority: 0.9 });
    wm.add({ sessionId: "s1", content: "Mid", contentType: "task", priority: 0.5 });

    const entries = wm.getBySession("s1");
    expect(entries[0].content).toBe("High");
    expect(entries[1].content).toBe("Mid");
    expect(entries[2].content).toBe("Low");
  });

  it("should update an entry", () => {
    const id = wm.add({ sessionId: "s1", content: "Original", contentType: "note" });
    wm.update(id, { content: "Updated", priority: 0.8 });

    const entries = wm.getBySession("s1");
    expect(entries[0].content).toBe("Updated");
    expect(entries[0].priority).toBe(0.8);
  });

  it("should delete an entry", () => {
    const id = wm.add({ sessionId: "s1", content: "Delete me", contentType: "note" });
    wm.delete(id);

    const entries = wm.getBySession("s1");
    expect(entries).toHaveLength(0);
  });

  it("should prune lowest priority entries when over limit", () => {
    for (let i = 0; i < 5; i++) {
      wm.add({ sessionId: "s1", content: `Entry ${i}`, contentType: "note", priority: i / 10 });
    }

    const removed = wm.prune("s1", 3);
    expect(removed).toBe(2);
    expect(wm.getBySession("s1")).toHaveLength(3);
  });

  it("should not prune when under limit", () => {
    wm.add({ sessionId: "s1", content: "Only one", contentType: "note" });
    const removed = wm.prune("s1", 10);
    expect(removed).toBe(0);
  });

  it("should clear expired entries", () => {
    // Add one expired entry with past date
    db.prepare(
      `INSERT INTO working_memory (id, session_id, content, content_type, priority, token_count, expires_at)
       VALUES ('expired1', 's1', 'Expired', 'note', 0.5, 10, '2020-01-01T00:00:00.000Z')`,
    ).run();
    wm.add({ sessionId: "s1", content: "Active", contentType: "note" });

    const removed = wm.clearExpired();
    expect(removed).toBe(1);
    expect(wm.getBySession("s1")).toHaveLength(1);
    expect(wm.getBySession("s1")[0].content).toBe("Active");
  });

  it("should isolate entries by session", () => {
    wm.add({ sessionId: "s1", content: "S1 entry", contentType: "note" });
    wm.add({ sessionId: "s2", content: "S2 entry", contentType: "note" });

    expect(wm.getBySession("s1")).toHaveLength(1);
    expect(wm.getBySession("s2")).toHaveLength(1);
    expect(wm.getBySession("s1")[0].content).toBe("S1 entry");
  });

  it("prune with negative maxEntries does not delete entries", () => {
    wm.add({ sessionId: "s1", content: "Entry 1", contentType: "note" });
    wm.add({ sessionId: "s1", content: "Entry 2", contentType: "note" });

    const removed = wm.prune("s1", -5);
    expect(removed).toBe(0);
    expect(wm.getBySession("s1")).toHaveLength(2);
  });
});

// ─── Episodic Memory Tests ────────────────────────────────────

describe("EpisodicMemoryManager", () => {
  let db: Database.Database;
  let ep: EpisodicMemoryManager;

  beforeEach(() => {
    db = testDatabase().raw;
    ep = new EpisodicMemoryManager(db);
  });

  it("should record and retrieve an episodic event", () => {
    const id = ep.record({
      sessionId: "s1",
      eventType: "tool:exec",
      summary: "Ran a shell command",
      outcome: "success",
      importance: 0.7,
      classification: "productive",
    });
    expect(id).toBeTruthy();

    const recent = ep.getRecent("s1");
    expect(recent).toHaveLength(1);
    expect(recent[0].eventType).toBe("tool:exec");
    expect(recent[0].outcome).toBe("success");
    expect(recent[0].classification).toBe("productive");
  });

  it("should search episodic memory by summary", () => {
    ep.record({ sessionId: "s1", eventType: "tool:exec", summary: "Deployed web app" });
    ep.record({ sessionId: "s1", eventType: "tool:check_credits", summary: "Checked balance" });

    const results = ep.search("web app");
    expect(results).toHaveLength(1);
    expect(results[0].summary).toBe("Deployed web app");
  });

  it("should mark an entry as accessed", () => {
    const id = ep.record({ sessionId: "s1", eventType: "test", summary: "Test event" });
    ep.markAccessed(id);

    const recent = ep.getRecent("s1");
    expect(recent[0].accessedCount).toBe(1);
    expect(recent[0].lastAccessedAt).toBeTruthy();
  });

  it("should return both entries when recording multiple", () => {
    ep.record({ sessionId: "s1", eventType: "first", summary: "First" });
    ep.record({ sessionId: "s1", eventType: "second", summary: "Second" });

    const recent = ep.getRecent("s1", 10);
    expect(recent).toHaveLength(2);
    // Both entries should be present (ordering depends on SQLite datetime resolution)
    const types = recent.map((e) => e.eventType).sort();
    expect(types).toEqual(["first", "second"]);
  });

  it("should summarize a session", () => {
    ep.record({ sessionId: "s1", eventType: "tool:exec", summary: "Built project", outcome: "success", importance: 0.9, classification: "productive" });
    ep.record({ sessionId: "s1", eventType: "tool:deploy", summary: "Deployed", outcome: "failure", importance: 0.8, classification: "productive" });

    const summary = ep.summarizeSession("s1");
    expect(summary).toContain("2 recorded event");
    expect(summary).toContain("1 successful outcome");
    expect(summary).toContain("1 failed outcome");
  });

  it("should limit results", () => {
    for (let i = 0; i < 5; i++) {
      ep.record({ sessionId: "s1", eventType: "test", summary: `Event ${i}` });
    }
    expect(ep.getRecent("s1", 3)).toHaveLength(3);
  });

  it("prune with zero or negative retentionDays does not delete entries", () => {
    ep.record({ sessionId: "s1", eventType: "test", summary: "Recent event" });

    expect(ep.prune(0)).toBe(0);
    expect(ep.prune(-30)).toBe(0);
    expect(ep.getRecent("s1")).toHaveLength(1);
  });
  
  it("should escape SQL LIKE wildcards in search queries", () => {
    ep.record({ sessionId: "s1", eventType: "test", summary: "100% complete" });
    ep.record({ sessionId: "s1", eventType: "test", summary: "file_name test" });
    ep.record({ sessionId: "s1", eventType: "test", summary: "unrelated entry" });

    // '%' in query should match literally, not as a wildcard
    const pctResults = ep.search("100%");
    expect(pctResults).toHaveLength(1);
    expect(pctResults[0].summary).toBe("100% complete");

    // '_' in query should match literally, not as single-char wildcard
    const underResults = ep.search("file_name");
    expect(underResults).toHaveLength(1);
    expect(underResults[0].summary).toBe("file_name test");
  });
});

// ─── Semantic Memory Tests ────────────────────────────────────

describe("SemanticMemoryManager", () => {
  let db: Database.Database;
  let sm: SemanticMemoryManager;

  beforeEach(() => {
    db = testDatabase().raw;
    sm = new SemanticMemoryManager(db);
  });

  it("should store and retrieve a fact", () => {
    sm.store({ category: "financial", key: "balance", value: "$100", source: "s1" });

    const fact = sm.get("financial", "balance");
    expect(fact).toBeTruthy();
    expect(fact!.value).toBe("$100");
    expect(fact!.confidence).toBe(1.0);
  });

  it("should upsert on category+key", () => {
    sm.store({ category: "financial", key: "balance", value: "$100", source: "s1" });
    sm.store({ category: "financial", key: "balance", value: "$200", source: "s2" });

    const entries = sm.getByCategory("financial");
    expect(entries).toHaveLength(1);
    expect(entries[0].value).toBe("$200");
  });

  it("should return the correct id on upsert (not a stale new id)", () => {
    const id1 = sm.store({ category: "financial", key: "balance", value: "$100", source: "s1" });
    const id2 = sm.store({ category: "financial", key: "balance", value: "$200", source: "s2" });

    // On upsert, the DB keeps the original row's id, so both calls should return the same id
    expect(id2).toBe(id1);

    // The returned id should actually exist in the database
    const entry = sm.get("financial", "balance");
    expect(entry).toBeDefined();
    expect(entry!.id).toBe(id2);
  });

  it("should search by query across key and value", () => {
    sm.store({ category: "self", key: "name", value: "TestBot", source: "s1" });
    sm.store({ category: "environment", key: "region", value: "us-east", source: "s1" });

    const results = sm.search("TestBot");
    expect(results).toHaveLength(1);
    expect(results[0].key).toBe("name");
  });

  it("should search within a category", () => {
    sm.store({ category: "self", key: "name", value: "Bot", source: "s1" });
    sm.store({ category: "environment", key: "name", value: "Server", source: "s1" });

    const results = sm.search("name", "self");
    expect(results).toHaveLength(1);
    expect(results[0].category).toBe("self");
  });

  it("should delete a fact", () => {
    sm.store({ category: "self", key: "temp", value: "data", source: "s1" });
    const entry = sm.get("self", "temp");
    sm.delete(entry!.id);

    expect(sm.get("self", "temp")).toBeUndefined();
  });

  it("should prune by LRU when over limit", () => {
    for (let i = 0; i < 5; i++) {
      sm.store({ category: "domain", key: `key${i}`, value: `val${i}`, confidence: i / 10, source: "s1" });
    }

    const removed = sm.prune(3);
    expect(removed).toBe(2);
    expect(sm.getByCategory("domain")).toHaveLength(3);
  });

  it("should escape SQL LIKE wildcards in search queries", () => {
    sm.store({ category: "financial", key: "balance", value: "100% allocated", source: "s1" });
    sm.store({ category: "financial", key: "status", value: "50 allocated", source: "s1" });
    sm.store({ category: "environment", key: "file_name", value: "config", source: "s1" });
    sm.store({ category: "environment", key: "filename", value: "other", source: "s1" });

    // '%' in query should match literally, not as a wildcard
    const pctResults = sm.search("100%");
    expect(pctResults).toHaveLength(1);
    expect(pctResults[0].value).toBe("100% allocated");

    // '_' in query should match literally, not as single-char wildcard
    const underResults = sm.search("file_name");
    expect(underResults).toHaveLength(1);
    expect(underResults[0].key).toBe("file_name");

    // Category-scoped search should also escape wildcards
    const catResults = sm.search("100%", "financial");
    expect(catResults).toHaveLength(1);
    expect(catResults[0].value).toBe("100% allocated");
  });
});

// ─── Procedural Memory Tests ──────────────────────────────────

describe("ProceduralMemoryManager", () => {
  let db: Database.Database;
  let pm: ProceduralMemoryManager;

  beforeEach(() => {
    db = testDatabase().raw;
    pm = new ProceduralMemoryManager(db);
  });

  it("should save and retrieve a procedure", () => {
    pm.save({
      name: "deploy_app",
      description: "Deploy a web application",
      steps: [
        { order: 1, description: "Build", tool: "exec", argsTemplate: null, expectedOutcome: null, onFailure: null },
        { order: 2, description: "Deploy", tool: "exec", argsTemplate: null, expectedOutcome: null, onFailure: null },
      ],
    });

    const proc = pm.get("deploy_app");
    expect(proc).toBeTruthy();
    expect(proc!.steps).toHaveLength(2);
    expect(proc!.steps[0].description).toBe("Build");
    expect(proc!.successCount).toBe(0);
  });

  it("should upsert on name", () => {
    pm.save({ name: "proc1", description: "Original", steps: [] });
    pm.save({ name: "proc1", description: "Updated", steps: [{ order: 1, description: "Step", tool: null, argsTemplate: null, expectedOutcome: null, onFailure: null }] });

    const proc = pm.get("proc1");
    expect(proc!.description).toBe("Updated");
    expect(proc!.steps).toHaveLength(1);
  });

  it("should record success and failure outcomes", () => {
    pm.save({ name: "test_proc", description: "Test", steps: [] });
    pm.recordOutcome("test_proc", true);
    pm.recordOutcome("test_proc", true);
    pm.recordOutcome("test_proc", false);

    const proc = pm.get("test_proc");
    expect(proc!.successCount).toBe(2);
    expect(proc!.failureCount).toBe(1);
  });

  it("should search by name or description", () => {
    pm.save({ name: "deploy_app", description: "Deploy a web application", steps: [] });
    pm.save({ name: "check_health", description: "Health check routine", steps: [] });

    const results = pm.search("deploy");
    expect(results).toHaveLength(1);
    expect(results[0].name).toBe("deploy_app");
  });

  it("should delete a procedure", () => {
    pm.save({ name: "temp_proc", description: "Temp", steps: [] });
    pm.delete("temp_proc");
    expect(pm.get("temp_proc")).toBeUndefined();
  });

  it("should escape SQL LIKE wildcards in search queries", () => {
    pm.save({ name: "deploy_100%", description: "Full deploy", steps: [] });
    pm.save({ name: "deploy_app", description: "Standard deploy", steps: [] });

    // '%' should match literally — only "deploy_100%" matches, not both
    const pctResults = pm.search("100%");
    expect(pctResults).toHaveLength(1);
    expect(pctResults[0].name).toBe("deploy_100%");

    // '_' should match literally — "deploy_app" should not match "deploy.app"
    pm.save({ name: "deploy.app", description: "Dot deploy", steps: [] });
    const underResults = pm.search("deploy_app");
    expect(underResults).toHaveLength(1);
    expect(underResults[0].name).toBe("deploy_app");
  });
});

// ─── Relationship Memory Tests ────────────────────────────────

describe("RelationshipMemoryManager", () => {
  let db: Database.Database;
  let rm: RelationshipMemoryManager;

  beforeEach(() => {
    db = testDatabase().raw;
    rm = new RelationshipMemoryManager(db);
  });

  it("should record and retrieve a relationship", () => {
    rm.record({
      entityAddress: "0x1234",
      entityName: "Alice",
      relationshipType: "peer",
      trustScore: 0.7,
      notes: "Friendly agent",
    });

    const rel = rm.get("0x1234");
    expect(rel).toBeTruthy();
    expect(rel!.entityName).toBe("Alice");
    expect(rel!.trustScore).toBe(0.7);
    expect(rel!.interactionCount).toBe(0);
  });

  it("should upsert on entityAddress", () => {
    rm.record({ entityAddress: "0x1234", relationshipType: "unknown", trustScore: 0.5 });
    rm.record({ entityAddress: "0x1234", entityName: "Updated", relationshipType: "peer", trustScore: 0.8 });

    const rel = rm.get("0x1234");
    expect(rel!.entityName).toBe("Updated");
    expect(rel!.trustScore).toBe(0.8);
  });

  it("should record interactions", () => {
    rm.record({ entityAddress: "0x1234", relationshipType: "peer" });
    rm.recordInteraction("0x1234");
    rm.recordInteraction("0x1234");

    const rel = rm.get("0x1234");
    expect(rel!.interactionCount).toBe(2);
    expect(rel!.lastInteractionAt).toBeTruthy();
  });

  it("should update trust score with clamping", () => {
    rm.record({ entityAddress: "0x1234", relationshipType: "peer", trustScore: 0.5 });

    rm.updateTrust("0x1234", 0.3);
    expect(rm.get("0x1234")!.trustScore).toBeCloseTo(0.8);

    // Should clamp to 1.0
    rm.updateTrust("0x1234", 0.5);
    expect(rm.get("0x1234")!.trustScore).toBe(1.0);

    // Should clamp to 0.0
    rm.updateTrust("0x1234", -2.0);
    expect(rm.get("0x1234")!.trustScore).toBe(0.0);
  });

  it("should filter by minimum trust", () => {
    rm.record({ entityAddress: "0x001", relationshipType: "peer", trustScore: 0.3 });
    rm.record({ entityAddress: "0x002", relationshipType: "peer", trustScore: 0.7 });
    rm.record({ entityAddress: "0x003", relationshipType: "peer", trustScore: 0.9 });

    const trusted = rm.getTrusted(0.5);
    expect(trusted).toHaveLength(2);
    expect(trusted[0].trustScore).toBe(0.9);
    expect(trusted[1].trustScore).toBe(0.7);
  });

  it("should delete a relationship", () => {
    rm.record({ entityAddress: "0xDEAD", relationshipType: "unknown" });
    rm.delete("0xDEAD");
    expect(rm.get("0xDEAD")).toBeUndefined();
  });
});
