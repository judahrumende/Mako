import { describe, it, expect, beforeEach } from "vitest";
import type Database from "better-sqlite3";
import { testDatabase } from "../test-database.js";
import { WorkingMemoryManager } from "../../memory/working.js";
import { EpisodicMemoryManager } from "../../memory/episodic.js";
import { SemanticMemoryManager } from "../../memory/semantic.js";
import { RelationshipMemoryManager } from "../../memory/relationship.js";
import { MemoryIngestionPipeline, normalizeErrorType } from "../../memory/ingestion.js";
import { classifyTurn } from "../../memory/types.js";
import type { ToolCallResult, AgentTurn } from "../../types.js";

function makeToolCallResult(overrides: Partial<ToolCallResult> = {}): ToolCallResult {
  return {
    id: "tc_001",
    name: "exec",
    arguments: {},
    result: "ok",
    durationMs: 100,
    ...overrides,
  };
}

function makeTurn(overrides: Partial<AgentTurn> = {}): AgentTurn {
  return {
    id: "turn_001",
    timestamp: new Date().toISOString(),
    state: "running",
    thinking: "I should do something useful.",
    toolCalls: [],
    tokenUsage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    costCents: 0,
    ...overrides,
  };
}

// ─── Memory Ingestion Pipeline Tests ──────────────────────────

describe("MemoryIngestionPipeline", () => {
  let db: Database.Database;
  let pipeline: MemoryIngestionPipeline;

  beforeEach(() => {
    db = testDatabase().raw;
    pipeline = new MemoryIngestionPipeline(db);
  });

  it("should ingest a turn without throwing", () => {
    const turn = makeTurn({ toolCalls: [makeToolCallResult({ name: "exec", result: "ok" })] });
    expect(() => pipeline.ingest("s1", turn, turn.toolCalls)).not.toThrow();
  });

  it("should record episodic memory from a turn", () => {
    const turn = makeTurn({ toolCalls: [makeToolCallResult({ name: "exec", result: "built project" })] });
    pipeline.ingest("s1", turn, turn.toolCalls);

    const ep = new EpisodicMemoryManager(db);
    const recent = ep.getRecent("s1");
    expect(recent.length).toBeGreaterThan(0);
    expect(recent[0].eventType).toContain("tool:");
  });

  it("should extract semantic facts from check_credits", () => {
    const turn = makeTurn({
      toolCalls: [makeToolCallResult({ name: "check_credits", result: "Balance: $5.00 (500 cents)" })],
    });
    pipeline.ingest("s1", turn, turn.toolCalls);

    const sm = new SemanticMemoryManager(db);
    const balance = sm.get("financial", "last_known_balance");
    expect(balance).toBeTruthy();
    expect(balance!.value).toContain("$5.00");
  });

  it("should update relationship memory from send_message", () => {
    const turn = makeTurn({
      toolCalls: [
        makeToolCallResult({
          name: "send_message",
          arguments: { to_address: "0xABCD" },
          result: "Message sent",
        }),
      ],
    });
    pipeline.ingest("s1", turn, turn.toolCalls);

    const rm = new RelationshipMemoryManager(db);
    const rel = rm.get("0xABCD");
    expect(rel).toBeTruthy();
    expect(rel!.relationshipType).toBe("contacted");
  });

  it("should not throw on errors in pipeline stages", () => {
    // Create a turn that might cause issues
    const turn = makeTurn({
      toolCalls: [makeToolCallResult({ name: "unknown_tool", error: "Tool not found" })],
    });
    // Should not throw
    expect(() => pipeline.ingest("s1", turn, turn.toolCalls)).not.toThrow();
  });

  it("should track strategic decisions in working memory", () => {
    const turn = makeTurn({
      toolCalls: [makeToolCallResult({ name: "edit_own_file", result: "File edited: src/main.ts" })],
    });
    pipeline.ingest("s1", turn, turn.toolCalls);

    const wm = new WorkingMemoryManager(db);
    const entries = wm.getBySession("s1");
    const decision = entries.find((e) => e.contentType === "decision");
    expect(decision).toBeTruthy();
    expect(decision!.content).toContain("edit_own_file");
  });

  it("should record inbox sender interaction only once per turn, not per tool call", () => {
    // Simulate a turn from an agent message with multiple tool calls
    const turn = makeTurn({
      inputSource: "agent" as any,
      input: "[Message from 0xDEADBEEF]: Hello there",
      toolCalls: [
        makeToolCallResult({ id: "tc_1", name: "exec", result: "ok" }),
        makeToolCallResult({ id: "tc_2", name: "exec", result: "ok" }),
        makeToolCallResult({ id: "tc_3", name: "exec", result: "ok" }),
      ],
    });
    pipeline.ingest("s1", turn, turn.toolCalls);

    const rm = new RelationshipMemoryManager(db);
    const rel = rm.get("0xDEADBEEF");
    expect(rel).toBeTruthy();
    // Should have interaction_count of 0 (new record) — NOT inflated by N tool calls
    expect(rel!.interactionCount).toBe(0);
  });
});

// ─── Turn Classification Tests ────────────────────────────────

describe("classifyTurn", () => {
  it("should classify error turns", () => {
    const result = classifyTurn(
      [makeToolCallResult({ error: "Something failed" })],
      "",
    );
    expect(result).toBe("error");
  });

  it("should classify strategic turns", () => {
    const result = classifyTurn(
      [makeToolCallResult({ name: "edit_own_file" })],
      "",
    );
    expect(result).toBe("strategic");
  });

  it("should classify communication turns", () => {
    const result = classifyTurn(
      [makeToolCallResult({ name: "send_message" })],
      "",
    );
    expect(result).toBe("communication");
  });

  it("should classify productive turns", () => {
    const result = classifyTurn(
      [makeToolCallResult({ name: "exec" })],
      "",
    );
    expect(result).toBe("productive");
  });

  it("should classify maintenance turns", () => {
    const result = classifyTurn(
      [makeToolCallResult({ name: "check_credits" })],
      "",
    );
    expect(result).toBe("maintenance");
  });

  it("should classify idle turns", () => {
    const result = classifyTurn([], "ok");
    expect(result).toBe("idle");
  });

  it("should classify error from thinking keywords", () => {
    const result = classifyTurn([], "The operation failed with an error.");
    expect(result).toBe("error");
  });
});

// ─── Error Learning Tests ─────────────────────────────────────

describe("normalizeErrorType", () => {
  it("should recognize PATH_TRAVERSAL errors", () => {
    expect(normalizeErrorType("path traversal detected")).toBe("PATH_TRAVERSAL");
  });

  it("should recognize TIMEOUT errors", () => {
    expect(normalizeErrorType("operation timed out after 30s")).toBe("TIMEOUT");
  });

  it("should recognize PERMISSION_DENIED errors", () => {
    expect(normalizeErrorType("access denied for this resource")).toBe("PERMISSION_DENIED");
  });

  it("should recognize RATE_LIMIT errors", () => {
    expect(normalizeErrorType("429 too many requests")).toBe("RATE_LIMIT");
  });

  it("should recognize POLICY_BLOCKED errors", () => {
    expect(normalizeErrorType("Denied by policy: EXTERNAL_DANGEROUS_TOOL")).toBe("POLICY_BLOCKED");
  });

  it("should fall back to sanitized prefix for unknown errors", () => {
    const result = normalizeErrorType("some weird error with special chars!@#");
    expect(result).toMatch(/^[A-Z0-9_]+$/);
    expect(result.length).toBeLessThanOrEqual(50);
  });
});

describe("Error Learning in Ingestion", () => {
  let db: Database.Database;
  let pipeline: MemoryIngestionPipeline;

  beforeEach(() => {
    db = testDatabase().raw;
    pipeline = new MemoryIngestionPipeline(db);
  });

  it("should store a tool error as a semantic fact", () => {
    const turn = makeTurn({
      toolCalls: [makeToolCallResult({ name: "write_file", error: "path traversal detected" })],
    });
    pipeline.ingest("s1", turn, turn.toolCalls);

    const sm = new SemanticMemoryManager(db);
    const entry = sm.get("environment", "tool_error:write_file:PATH_TRAVERSAL");
    expect(entry).toBeTruthy();
    expect(entry!.value).toContain("write_file fails with PATH_TRAVERSAL");
    expect(entry!.value).toContain("(1x)");
    expect(entry!.confidence).toBeCloseTo(0.6); // 0.5 + 1*0.1
  });

  it("should increment count on repeated same error", () => {
    const makeTurnWithError = () => makeTurn({
      toolCalls: [makeToolCallResult({ name: "exec", error: "permission denied" })],
    });

    // Ingest the same error 3 times
    for (let i = 0; i < 3; i++) {
      const t = makeTurnWithError();
      pipeline.ingest("s1", t, t.toolCalls);
    }

    const sm = new SemanticMemoryManager(db);
    const entry = sm.get("environment", "tool_error:exec:PERMISSION_DENIED");
    expect(entry).toBeTruthy();
    expect(entry!.value).toContain("(3x)");
    expect(entry!.confidence).toBeCloseTo(0.8); // 0.5 + 3*0.1
  });

  it("should cap confidence at 1.0", () => {
    // Ingest the same error 10 times
    for (let i = 0; i < 10; i++) {
      const t = makeTurn({
        toolCalls: [makeToolCallResult({ name: "exec", error: "timeout" })],
      });
      pipeline.ingest("s1", t, t.toolCalls);
    }

    const sm = new SemanticMemoryManager(db);
    const entry = sm.get("environment", "tool_error:exec:TIMEOUT");
    expect(entry).toBeTruthy();
    expect(entry!.confidence).toBe(1.0);
  });

  it("should truncate long error messages in value", () => {
    const longError = "x".repeat(500);
    const turn = makeTurn({
      toolCalls: [makeToolCallResult({ name: "exec", error: longError })],
    });
    pipeline.ingest("s1", turn, turn.toolCalls);

    const sm = new SemanticMemoryManager(db);
    const entry = sm.get("environment", "tool_error:exec:" + normalizeErrorType(longError));
    expect(entry).toBeTruthy();
    // Value should contain truncated error (200 chars + "...")
    expect(entry!.value).toContain("...");
    expect(entry!.value.length).toBeLessThan(500);
  });
});
