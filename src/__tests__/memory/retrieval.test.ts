import { describe, it, expect, beforeEach, onTestFinished } from "vitest";
import Database from "better-sqlite3";
import { testDatabase } from "../test-database.js";
import { WorkingMemoryManager } from "../../memory/working.js";
import { EpisodicMemoryManager } from "../../memory/episodic.js";
import { SemanticMemoryManager } from "../../memory/semantic.js";
import { MemoryBudgetManager } from "../../memory/budget.js";
import { MemoryRetriever } from "../../memory/retrieval.js";
import { formatMemoryBlock } from "../../agent/context.js";
import { DEFAULT_MEMORY_BUDGET } from "../../types.js";
import type { MemoryRetrievalResult } from "../../types.js";

// ─── Memory Budget Tests ──────────────────────────────────────

describe("MemoryBudgetManager", () => {
  it("should trim memories to fit budget", () => {
    const budget = new MemoryBudgetManager({
      workingMemoryTokens: 10,
      episodicMemoryTokens: 10,
      semanticMemoryTokens: 10,
      proceduralMemoryTokens: 10,
      relationshipMemoryTokens: 10,
    });

    // Place the small entry first so it passes budget, then the large entry gets trimmed
    const largeContent = "x".repeat(200); // ~50 tokens
    const raw: MemoryRetrievalResult = {
      workingMemory: [
        { id: "1", sessionId: "s1", content: "short", contentType: "note", priority: 0.5, tokenCount: 2, expiresAt: null, sourceTurn: null, createdAt: "" },
        { id: "2", sessionId: "s1", content: largeContent, contentType: "goal", priority: 0.9, tokenCount: 50, expiresAt: null, sourceTurn: null, createdAt: "" },
      ],
      episodicMemory: [],
      semanticMemory: [],
      proceduralMemory: [],
      relationships: [],
      totalTokens: 0,
    };

    const result = budget.allocate(raw);
    // Only the short entry fits within the 10-token budget
    expect(result.workingMemory).toHaveLength(1);
    expect(result.workingMemory[0].id).toBe("1");
    expect(result.totalTokens).toBeGreaterThan(0);
  });

  it("should calculate total budget", () => {
    const budget = new MemoryBudgetManager(DEFAULT_MEMORY_BUDGET);
    expect(budget.getTotalBudget()).toBe(10000); // 1500+3000+3000+1500+1000
  });

  it("should estimate tokens from text", () => {
    const budget = new MemoryBudgetManager(DEFAULT_MEMORY_BUDGET);
    // ~4 chars per token
    expect(budget.estimateTokens("Hello world")).toBeGreaterThan(0);
    expect(budget.estimateTokens("")).toBe(0);
  });
});

// ─── Memory Retriever Tests ───────────────────────────────────

describe("MemoryRetriever", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = testDatabase().raw;
  });

  it("should retrieve memories across all tiers", () => {
    const wm = new WorkingMemoryManager(db);
    const ep = new EpisodicMemoryManager(db);
    const sm = new SemanticMemoryManager(db);

    wm.add({ sessionId: "s1", content: "Goal: deploy app", contentType: "goal", priority: 0.9 });
    ep.record({ sessionId: "s1", eventType: "tool:exec", summary: "Ran build", outcome: "success" });
    sm.store({ category: "self", key: "name", value: "TestBot", source: "s1" });

    const retriever = new MemoryRetriever(db);
    const result = retriever.retrieve("s1");

    expect(result.workingMemory.length).toBeGreaterThan(0);
    expect(result.episodicMemory.length).toBeGreaterThan(0);
    expect(result.semanticMemory.length).toBeGreaterThan(0);
    expect(result.totalTokens).toBeGreaterThan(0);
  });

  it("should return empty result on error", () => {
    const badDb = new Database(":memory:");
    onTestFinished(() => badDb.close());
    // No tables created — will throw when querying
    const retriever = new MemoryRetriever(badDb);
    const result = retriever.retrieve("s1");

    expect(result.workingMemory).toHaveLength(0);
    expect(result.totalTokens).toBe(0);
  });

  it("should use input for semantic/procedural search", () => {
    const sm = new SemanticMemoryManager(db);
    sm.store({ category: "domain", key: "deploy_target", value: "production", source: "s1" });
    sm.store({ category: "domain", key: "test_env", value: "staging", source: "s1" });

    const retriever = new MemoryRetriever(db);
    const result = retriever.retrieve("s1", "deploy");

    // Should find the deploy_target entry via search
    const found = result.semanticMemory.find((e) => e.key === "deploy_target");
    expect(found).toBeTruthy();
  });
});

// ─── Context Formatting Tests ─────────────────────────────────

describe("formatMemoryBlock", () => {
  it("should format an empty result as empty string", () => {
    const result: MemoryRetrievalResult = {
      workingMemory: [],
      episodicMemory: [],
      semanticMemory: [],
      proceduralMemory: [],
      relationships: [],
      totalTokens: 0,
    };
    expect(formatMemoryBlock(result)).toBe("");
  });

  it("should format working memory entries", () => {
    const result: MemoryRetrievalResult = {
      workingMemory: [
        { id: "1", sessionId: "s1", content: "Deploy app", contentType: "goal", priority: 0.9, tokenCount: 5, expiresAt: null, sourceTurn: null, createdAt: "" },
      ],
      episodicMemory: [],
      semanticMemory: [],
      proceduralMemory: [],
      relationships: [],
      totalTokens: 5,
    };

    const block = formatMemoryBlock(result);
    expect(block).toContain("Working Memory");
    expect(block).toContain("[goal]");
    expect(block).toContain("Deploy app");
    expect(block).toContain("p=0.9");
  });

  it("should format all memory tiers", () => {
    const result: MemoryRetrievalResult = {
      workingMemory: [
        { id: "1", sessionId: "s1", content: "Goal", contentType: "goal", priority: 0.9, tokenCount: 3, expiresAt: null, sourceTurn: null, createdAt: "" },
      ],
      episodicMemory: [
        { id: "2", sessionId: "s1", eventType: "tool:exec", summary: "Ran build", detail: null, outcome: "success", importance: 0.7, embeddingKey: null, tokenCount: 5, accessedCount: 0, lastAccessedAt: null, classification: "productive", createdAt: "" },
      ],
      semanticMemory: [
        { id: "3", category: "self", key: "name", value: "Bot", confidence: 1.0, source: "s1", embeddingKey: null, lastVerifiedAt: null, createdAt: "", updatedAt: "" },
      ],
      proceduralMemory: [
        { id: "4", name: "deploy", description: "Deploy app", steps: [{ order: 1, description: "Build", tool: "exec", argsTemplate: null, expectedOutcome: null, onFailure: null }], successCount: 3, failureCount: 1, lastUsedAt: null, createdAt: "", updatedAt: "" },
      ],
      relationships: [
        { id: "5", entityAddress: "0x1234", entityName: "Alice", relationshipType: "peer", trustScore: 0.8, interactionCount: 5, lastInteractionAt: null, notes: null, createdAt: "", updatedAt: "" },
      ],
      totalTokens: 50,
    };

    const block = formatMemoryBlock(result);
    expect(block).toContain("Working Memory");
    expect(block).toContain("Recent History");
    expect(block).toContain("Known Facts");
    expect(block).toContain("Known Procedures");
    expect(block).toContain("Known Entities");
    expect(block).toContain("50 tokens");
  });
});
