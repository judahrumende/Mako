import { describe, it, expect, beforeEach } from "vitest";
import type Database from "better-sqlite3";
import { testDatabase } from "../test-database.js";
import { WorkingMemoryManager } from "../../memory/working.js";
import { SemanticMemoryManager } from "../../memory/semantic.js";
import {
  rememberFact,
  recallFacts,
  setGoal,
  completeGoal,
  saveProcedure,
  recallProcedure,
  noteAboutAgent,
  reviewMemory,
  forget,
} from "../../memory/tools.js";

// ─── Memory Tools Tests ───────────────────────────────────────

describe("Memory Tools", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = testDatabase().raw;
  });

  describe("rememberFact / recallFacts", () => {
    it("should store and recall a fact", () => {
      const storeResult = rememberFact(db, {
        category: "self",
        key: "version",
        value: "1.0.0",
      });
      expect(storeResult).toContain("Fact stored");

      const recallResult = recallFacts(db, { category: "self" });
      expect(recallResult).toContain("version");
      expect(recallResult).toContain("1.0.0");
    });

    it("should search facts by query", () => {
      rememberFact(db, { category: "environment", key: "server", value: "us-east-1" });
      rememberFact(db, { category: "financial", key: "balance", value: "$50" });

      const result = recallFacts(db, { query: "east" });
      expect(result).toContain("us-east-1");
      expect(result).not.toContain("$50");
    });

    it("should prompt for category or query", () => {
      const result = recallFacts(db, {});
      expect(result).toContain("provide a category or query");
    });
  });

  describe("setGoal / completeGoal", () => {
    it("should set and complete a goal", () => {
      const setResult = setGoal(db, { sessionId: "s1", content: "Deploy the app" });
      expect(setResult).toContain("Goal set");

      // Extract goal ID from review
      const review = reviewMemory(db, { sessionId: "s1" });
      const idMatch = review.match(/\[id: ([^\]]+)\]/);
      expect(idMatch).toBeTruthy();

      const completeResult = completeGoal(db, {
        goalId: idMatch![1],
        sessionId: "s1",
        outcome: "Successfully deployed",
      });
      expect(completeResult).toContain("Goal completed");

      // Goal should be removed from working memory
      const reviewAfter = reviewMemory(db, { sessionId: "s1" });
      expect(reviewAfter).toContain("(empty)");
    });

    it("should return error for non-existent goal", () => {
      const result = completeGoal(db, { goalId: "nonexistent", sessionId: "s1" });
      expect(result).toContain("not found");
    });
  });

  describe("saveProcedure / recallProcedure", () => {
    it("should save and recall a procedure", () => {
      const saveResult = saveProcedure(db, {
        name: "build_project",
        description: "Build the TypeScript project",
        steps: JSON.stringify([
          { order: 1, description: "npm install", tool: "exec", argsTemplate: null, expectedOutcome: null, onFailure: null },
          { order: 2, description: "npm run build", tool: "exec", argsTemplate: null, expectedOutcome: null, onFailure: null },
        ]),
      });
      expect(saveResult).toContain("Procedure saved");
      expect(saveResult).toContain("2 step(s)");

      const recallResult = recallProcedure(db, { name: "build_project" });
      expect(recallResult).toContain("build_project");
      expect(recallResult).toContain("npm install");
    });

    it("should search procedures by query", () => {
      saveProcedure(db, { name: "deploy", description: "Deploy app", steps: "[]" });
      saveProcedure(db, { name: "test", description: "Run tests", steps: "[]" });

      const result = recallProcedure(db, { query: "deploy" });
      expect(result).toContain("deploy");
      expect(result).not.toContain("test");
    });
  });

  describe("noteAboutAgent", () => {
    it("should record a relationship note", () => {
      const result = noteAboutAgent(db, {
        entityAddress: "0xABC",
        entityName: "Helper Bot",
        relationshipType: "service",
        notes: "Provides build services",
        trustScore: 0.8,
      });
      expect(result).toContain("Relationship noted");
      expect(result).toContain("0xABC");
    });
  });

  describe("reviewMemory", () => {
    it("should show empty state", () => {
      const result = reviewMemory(db, { sessionId: "s1" });
      expect(result).toContain("Working Memory");
      expect(result).toContain("(empty)");
    });

    it("should show working memory entries", () => {
      setGoal(db, { sessionId: "s1", content: "Test goal" });
      const result = reviewMemory(db, { sessionId: "s1" });
      expect(result).toContain("Test goal");
      expect(result).toContain("[goal]");
    });
  });

  describe("forget", () => {
    it("should remove a working memory entry", () => {
      const wm = new WorkingMemoryManager(db);
      const id = wm.add({ sessionId: "s1", content: "Remove me", contentType: "note" });

      const result = forget(db, { id, memoryType: "working" });
      expect(result).toContain("forgotten");
      expect(wm.getBySession("s1")).toHaveLength(0);
    });

    it("should protect creator semantic entries", () => {
      const sm = new SemanticMemoryManager(db);
      sm.store({ category: "creator", key: "creator_address", value: "0xCreator", source: "genesis" });

      const entry = sm.get("creator", "creator_address");
      const result = forget(db, { id: entry!.id, memoryType: "semantic" });
      expect(result).toContain("Cannot forget creator-level");
    });

    it("should return error for unknown memory type", () => {
      const result = forget(db, { id: "123", memoryType: "invalid" });
      expect(result).toContain("Unknown memory type");
    });

    it("should return error for non-existent entry", () => {
      const result = forget(db, { id: "nonexistent", memoryType: "working" });
      expect(result).toContain("not found");
    });
  });
});
