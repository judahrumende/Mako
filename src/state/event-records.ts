import type BetterSqlite3 from "better-sqlite3";
import { ulid } from "ulid";

type DatabaseType = BetterSqlite3.Database;

export interface EventStreamRow {
  id: string;
  type: string;
  agentAddress: string;
  goalId: string | null;
  taskId: string | null;
  content: string;
  tokenCount: number;
  compactedTo: string | null;
  createdAt: string;
}

export function insertEvent(
  db: DatabaseType,
  row: {
    type: string;
    agentAddress: string;
    goalId?: string | null;
    taskId?: string | null;
    content: string;
    tokenCount: number;
    compactedTo?: string | null;
  },
): string {
  const id = ulid();

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO event_stream (id, type, agent_address, goal_id, task_id, content, token_count, compacted_to, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    row.type,
    row.agentAddress,
    row.goalId ?? null,
    row.taskId ?? null,
    row.content,
    row.tokenCount,
    row.compactedTo ?? null,
    now,
  );
  return id;
}

export function getRecentEvents(db: DatabaseType, agentAddress: string, limit: number = 50): EventStreamRow[] {
  const rows = db
    .prepare("SELECT * FROM event_stream WHERE agent_address = ? ORDER BY created_at DESC LIMIT ?")
    .all(agentAddress, limit) as any[];
  return rows.map(deserializeEventStreamRow).reverse();
}

export function getEventsByGoal(db: DatabaseType, goalId: string, limit: number = 200): EventStreamRow[] {
  const rows = db
    .prepare("SELECT * FROM event_stream WHERE goal_id = ? ORDER BY created_at ASC LIMIT ?")
    .all(goalId, limit) as any[];
  return rows.map(deserializeEventStreamRow);
}

export function getEventsByType(
  db: DatabaseType,
  type: string,
  since?: string,
  limit: number = 200,
): EventStreamRow[] {
  if (since) {
    const rows = db
      .prepare("SELECT * FROM event_stream WHERE type = ? AND created_at >= ? ORDER BY created_at ASC LIMIT ?")
      .all(type, since, limit) as any[];
    return rows.map(deserializeEventStreamRow);
  }

  const rows = db
    .prepare("SELECT * FROM event_stream WHERE type = ? ORDER BY created_at ASC LIMIT ?")
    .all(type, limit) as any[];
  return rows.map(deserializeEventStreamRow);
}

function deserializeEventStreamRow(row: any): EventStreamRow {
  return {
    id: row.id,
    type: row.type,
    agentAddress: row.agent_address,
    goalId: row.goal_id ?? null,
    taskId: row.task_id ?? null,
    content: row.content,
    tokenCount: row.token_count,
    compactedTo: row.compacted_to ?? null,
    createdAt: row.created_at,
  };
}
