import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { activeSessionTurn, conversationTurnRelation } from "./conversation-turns.js";

export const sessionInactivityMs = 150 * 60_000;

export type SessionRoute =
  | { kind: "selected"; conversationId: string }
  | { kind: "automatic"; contextConversationId: string | null; workIdentity?: string };

type Grouping = "owner-selected" | "new-work" | "inactivity" | "historical";

interface Session {
  id: string;
  conversationId: string;
  workIdentity: string | null;
  relatedSessionId: string | null;
  relatedConversationId: string | null;
  grouping: Grouping;
  archived: number;
  lastActivityAt: number | null;
  active: boolean;
}

export function createWorkSession(db: Database.Database, conversationId: string, grouping: Grouping,
  workIdentity: string | null = null, relatedSessionId: string | null = null) {
  db.prepare("INSERT INTO work_sessions(id,conversationId,workIdentity,relatedSessionId,grouping) VALUES (?,?,?,?,?)")
    .run(randomUUID(), conversationId, workIdentity, relatedSessionId, grouping);
}

type SessionHistory = { turns: string; hasActivity: boolean; commands?: string };

function hasLocalTurns(db: Database.Database) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cc_turns'").get());
}

function sessions(db: Database.Database, prefix: string, conversationId: string | null = null, history?: SessionHistory): Session[] {
  const commands = history?.commands ?? "cc_turns";
  const localActivity = prefix === "chief-chat-" && hasLocalTurns(db)
    ? `COALESCE((SELECT MAX(createdAt) FROM ${commands} WHERE conversationId=c.id),0)` : "0";
  const activity = history?.hasActivity === false ? "0" : "COALESCE((SELECT MAX(at) FROM chief_activity WHERE job_id=m.jobId),0)";
  const rows = db.prepare<[string | null, string | null], Omit<Session, "active"> & { active: number }>(`
    SELECT s.id,s.conversationId,s.workIdentity,s.relatedSessionId,s.grouping,c.archived,prior.conversationId AS relatedConversationId,
      NULLIF(MAX(MAX(${localActivity}, COALESCE(m.createdAt,0), COALESCE(m.lastEventAt,0), COALESCE(m.startedAt,0),
        COALESCE(m.finishedAt,0), ${activity})),0) AS lastActivityAt,
      MAX(CASE WHEN m.id IS NOT NULL AND ${activeSessionTurn} THEN 1 ELSE 0 END) AS active
    FROM work_sessions s JOIN chief_conversations c ON c.id=s.conversationId
    LEFT JOIN work_sessions prior ON prior.id=s.relatedSessionId
    LEFT JOIN ${history?.turns ?? conversationTurnRelation(db, prefix)} m ON m.conversationId=c.id
    WHERE (? IS NULL OR s.conversationId=?) GROUP BY s.id`).all(conversationId, conversationId)
    .map(row => ({ ...row, active: Boolean(row.active) }));
  if (prefix === "chief-chat-" && hasLocalTurns(db)) {
    const reviews = db.prepare<[], { conversationId: string; active: number; at: number }>(`
      SELECT t.conversationId,MAX(j.state IN ('queued','running','needs_review')) AS active,MAX(j.transition_at) AS at
      FROM cc_operations o JOIN ${commands} t ON t.id=o.turnId JOIN agent_jobs j ON j.id=o.jobId
      WHERE o.type='business_review' GROUP BY t.conversationId`).all();
    const byId = new Map(rows.map(row => [row.conversationId, row]));
    for (const review of reviews) {
      const row = byId.get(review.conversationId);
      if (row) {
        row.active ||= Boolean(review.active);
        row.lastActivityAt = Math.max(row.lastActivityAt ?? 0, review.at);
      }
    }
  }
  if (prefix !== "chief-chat-" || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_delegations'").get()) return rows;
  const delegated = new Map(db.prepare<[], { conversationId: string; active: number; lastActivityAt: number }>(
    `SELECT originConversationId AS conversationId, MAX(updatedAt) AS lastActivityAt,
      MAX(state IN ('pending','queued','running','waiting')) AS active FROM chief_delegations GROUP BY originConversationId`,
  ).all().map(row => [row.conversationId, row]));
  return rows.map(row => {
    const work = delegated.get(row.conversationId);
    return work ? { ...row, active: row.active || Boolean(work.active), lastActivityAt: Math.max(row.lastActivityAt ?? 0, work.lastActivityAt) } : row;
  });
}

export function workSessionEvidence(db: Database.Database, prefix: string, conversationId?: string, history?: SessionHistory) {
  return new Map(sessions(db, prefix, conversationId, history).map(({ archived, ...session }) => [session.conversationId, session]));
}

const routineWords = new Set(`a an the of at with by about as and or is are be it this that those these our your my me we you please
  research investigate summarize summarise review draft prepare create write update revise compare check find show explain plan analyze analyse continue
  report task work project information details result results help`.split(/\s+/u));

function subject(text: string) {
  const firstLine = text.trim().split(/[\r\n\u2028\u2029]/u)[0] ?? "";
  return (firstLine.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(word => !routineWords.has(word))
    .map(word => word.length > 3 && /[^siu]s$/u.test(word) ? word.slice(0, -1) : word)
    .join(" ");
}

function workTopic(text: string) {
  const reference = /^(?:please\s+)?(?:add|include|append|change|remove)\s+.+?\s+(?:to|in|from)\s+(.+)$/iu.exec(text.trim());
  return subject(reference?.[1] ?? text);
}

export function relatedWorkTopic(earlier: string, current: string, contextual = false): boolean {
  const previous = subject(earlier);
  const topic = workTopic(current);
  if (!previous || !topic) return false;
  if (previous === topic) return true;
  if (!contextual) return false;
  const before = previous.split(" ");
  const after = topic.split(" ");
  const [shorter, longer] = before.length <= after.length ? [before, after] : [after, before];
  return longer.length - shorter.length <= 2 && shorter.every(word => longer.includes(word));
}

function relatedSessions(db: Database.Database, candidates: Session[], route: Extract<SessionRoute, { kind: "automatic" }>, text: string) {
  if (route.workIdentity !== undefined) return candidates.filter(session => session.workIdentity === route.workIdentity);
  const unkeyed = candidates.filter(session => session.workIdentity === null);
  if (/^(?:please\s+|(?:can|could) you\s+)?(?:continue(?:\s+(?:this|that|the)\s+work)?|make\s+(?:it|that)\s+(?:shorter|longer|clearer)|revise\s+(?:it|that|the above)|try again|what did you find)[.!?]?$/iu.test(text.trim())) {
    return unkeyed.filter(session => session.conversationId === route.contextConversationId && session.lastActivityAt !== null);
  }
  if (!workTopic(text)) return [];
  const matches = new Set<string>();
  const local = hasLocalTurns(db) ? " UNION ALL SELECT conversationId,json_extract(request,'$.text') AS text FROM cc_turns" : "";
  for (const row of db.prepare<[], { conversationId: string; text: string }>("SELECT conversationId,text FROM chief_messages" + local).iterate()) {
    if (matches.has(row.conversationId)) continue;
    if (relatedWorkTopic(row.text, text, row.conversationId === route.contextConversationId)) {
      matches.add(row.conversationId);
    }
  }
  return unkeyed.filter(session => matches.has(session.conversationId));
}

export type SessionDecision =
  | { kind: "continue"; conversationId: string }
  | { kind: "start"; relatedSessionId: string | null; grouping: "new-work" | "inactivity"; workIdentity: string | null };

/** Caller resolves and persists the decision inside the same agent database write transaction. */
export function decideWorkSession(db: Database.Database, prefix: string, route: SessionRoute, text: string, now: number,
  { continueContext = false } = {}): SessionDecision {
  if (route.kind === "selected") return { kind: "continue", conversationId: route.conversationId };
  const records = sessions(db, prefix);
  const available = records.filter(session => !session.archived);
  // A scoped follow-up has a known topic even when the new words do not overlap.
  // The normal inactivity and active-session rules still apply.
  const related = continueContext && route.contextConversationId
    ? available.filter(session => session.conversationId === route.contextConversationId)
    : relatedSessions(db, available, route, text);
  related.sort((a, b) => Number(b.active) - Number(a.active) || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
  const candidate = related[0];
  const byId = new Map(records.map(session => [session.id, session]));
  function lineage(session: Session): string {
    while (session.relatedSessionId) {
      const parent = byId.get(session.relatedSessionId);
      if (!parent) break;
      session = parent;
    }
    return session.id;
  }
  const ambiguous = route.workIdentity === undefined && new Set(related.map(lineage)).size > 1;
  if (candidate && !ambiguous && !(related[1]?.active && candidate.active)) {
    if (candidate.active || (candidate.lastActivityAt !== null && now - candidate.lastActivityAt < sessionInactivityMs)) {
      return { kind: "continue", conversationId: candidate.conversationId };
    }
    return { kind: "start", relatedSessionId: candidate.id, grouping: "inactivity", workIdentity: route.workIdentity ?? null };
  }
  return { kind: "start", relatedSessionId: null, grouping: "new-work", workIdentity: route.workIdentity ?? null };
}

export function conversationTitle(text: string, maxLength = 72): string {
  const line = text.trim().split(/[\r\n\u2028\u2029]/u)[0]?.replace(/\s+/gu, " ").trim() || "New chat";
  return Array.from(line).slice(0, maxLength).join("");
}
