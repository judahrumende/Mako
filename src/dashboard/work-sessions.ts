import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { jobEvidenceFields } from "../state/jobs.js";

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

export function initializeWorkSessions(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS work_sessions (
    id TEXT PRIMARY KEY,
    conversationId TEXT NOT NULL UNIQUE REFERENCES chief_conversations(id),
    workIdentity TEXT,
    relatedSessionId TEXT REFERENCES work_sessions(id),
    grouping TEXT NOT NULL CHECK(grouping IN ('owner-selected','new-work','inactivity','historical'))
  );`);
  const missing = db.prepare<[], { id: string }>(`SELECT c.id FROM chief_conversations c
    LEFT JOIN work_sessions s ON s.conversationId=c.id WHERE s.id IS NULL`).all();
  if (missing.length) db.transaction(() => {
    const insert = db.prepare("INSERT OR IGNORE INTO work_sessions(id,conversationId,grouping) VALUES (?,?, 'historical')");
    for (const row of missing) insert.run(randomUUID(), row.id);
  }).immediate();
}

export function createWorkSession(db: Database.Database, conversationId: string, grouping: Grouping,
  workIdentity: string | null = null, relatedSessionId: string | null = null) {
  db.prepare("INSERT INTO work_sessions(id,conversationId,workIdentity,relatedSessionId,grouping) VALUES (?,?,?,?,?)")
    .run(randomUUID(), conversationId, workIdentity, relatedSessionId, grouping);
}

function sessions(db: Database.Database, prefix: string, conversationId: string | null = null): Session[] {
  const rows = db.prepare<[string, string | null, string | null], Omit<Session, "active"> & { active: number }>(`
    WITH evidence AS (SELECT id,state,${jobEvidenceFields(db)} FROM agent_jobs)
    SELECT s.*, c.archived, prior.conversationId AS relatedConversationId,
      NULLIF(MAX(MAX(COALESCE(m.createdAt,0), COALESCE(j.lastEventAt,0), COALESCE(j.startedAt,0),
        COALESCE(j.finishedAt,0), COALESCE((SELECT MAX(at) FROM chief_activity WHERE job_id=j.id),0))),0) AS lastActivityAt,
      MAX(CASE WHEN m.id IS NOT NULL AND (j.state IN ('queued','running','needs_review')
        OR (j.id IS NULL AND m.dispatchError IS NULL)) THEN 1 ELSE 0 END) AS active
    FROM work_sessions s JOIN chief_conversations c ON c.id=s.conversationId
    LEFT JOIN work_sessions prior ON prior.id=s.relatedSessionId
    LEFT JOIN chief_messages m ON m.conversationId=c.id
    LEFT JOIN evidence j ON j.id=?||m.id
    WHERE (? IS NULL OR s.conversationId=?) GROUP BY s.id`).all(prefix, conversationId, conversationId)
    .map(row => ({ ...row, active: Boolean(row.active) }));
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

export function workSessionEvidence(db: Database.Database, prefix: string, conversationId?: string) {
  return new Map(sessions(db, prefix, conversationId).map(({ archived, ...session }) => [session.conversationId, session]));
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
  for (const row of db.prepare<[], { conversationId: string; text: string }>("SELECT conversationId,text FROM chief_messages").iterate()) {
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
export function decideWorkSession(db: Database.Database, prefix: string, route: SessionRoute, text: string, now: number): SessionDecision {
  if (route.kind === "selected") return { kind: "continue", conversationId: route.conversationId };
  const records = sessions(db, prefix);
  const related = relatedSessions(db, records.filter(session => !session.archived), route, text)
    .sort((a, b) => Number(b.active) - Number(a.active) || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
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
