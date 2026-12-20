export type WorkingMemoryType = "goal" | "observation" | "plan" | "reflection" | "task" | "decision" | "note" | "summary";

export interface WorkingMemoryEntry {
  id: string; // ULID
  sessionId: string;
  content: string;
  contentType: WorkingMemoryType;
  priority: number; // 0.0-1.0
  tokenCount: number;
  expiresAt: string | null; // ISO 8601 or null
  sourceTurn: string | null; // turn_id
  createdAt: string;
}

export type TurnClassification = "strategic" | "productive" | "communication" | "maintenance" | "idle" | "error";

export interface EpisodicMemoryEntry {
  id: string; // ULID
  sessionId: string;
  eventType: string;
  summary: string;
  detail: string | null;
  outcome: "success" | "failure" | "partial" | "neutral" | null;
  importance: number; // 0.0-1.0
  embeddingKey: string | null;
  tokenCount: number;
  accessedCount: number;
  lastAccessedAt: string | null;
  classification: TurnClassification;
  createdAt: string;
}

export type SemanticCategory = "self" | "environment" | "financial" | "agent" | "domain" | "procedural_ref" | "creator";

export interface SemanticMemoryEntry {
  id: string; // ULID
  category: SemanticCategory;
  key: string;
  value: string;
  confidence: number; // 0.0-1.0
  source: string; // session_id or turn_id
  embeddingKey: string | null;
  lastVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProceduralStep {
  order: number;
  description: string;
  tool: string | null;
  argsTemplate: Record<string, string> | null;
  expectedOutcome: string | null;
  onFailure: string | null;
}

export interface ProceduralMemoryEntry {
  id: string; // ULID
  name: string; // unique
  description: string;
  steps: ProceduralStep[];
  successCount: number;
  failureCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RelationshipMemoryEntry {
  id: string; // ULID
  entityAddress: string; // unique
  entityName: string | null;
  relationshipType: string;
  trustScore: number; // 0.0-1.0
  interactionCount: number;
  lastInteractionAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SessionSummaryEntry {
  id: string; // ULID
  sessionId: string; // unique
  summary: string;
  keyDecisions: string[]; // JSON-serialized
  toolsUsed: string[]; // JSON-serialized
  outcomes: string[]; // JSON-serialized
  turnCount: number;
  totalTokens: number;
  totalCostCents: number;
  createdAt: string;
}

export interface MemoryRetrievalResult {
  workingMemory: WorkingMemoryEntry[];
  episodicMemory: EpisodicMemoryEntry[];
  semanticMemory: SemanticMemoryEntry[];
  proceduralMemory: ProceduralMemoryEntry[];
  relationships: RelationshipMemoryEntry[];
  totalTokens: number;
}

export interface MemoryBudget {
  workingMemoryTokens: number; // default: 1500
  episodicMemoryTokens: number; // default: 3000
  semanticMemoryTokens: number; // default: 3000
  proceduralMemoryTokens: number; // default: 1500
  relationshipMemoryTokens: number; // default: 1000
}

export const DEFAULT_MEMORY_BUDGET: MemoryBudget = {
  workingMemoryTokens: 1500,
  episodicMemoryTokens: 3000,
  semanticMemoryTokens: 3000,
  proceduralMemoryTokens: 1500,
  relationshipMemoryTokens: 1000,
};
