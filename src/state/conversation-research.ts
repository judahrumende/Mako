import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import type { WorkScope } from "./work-scope.js";

export type DiscoveredSource = { title: string; url: string; snippet: string };
type SearchStatus = "blocked" | "reserved" | "succeeded" | "failed";
type SearchOutcome = "not-dispatched" | "pending" | "confirmed" | "rejected" | "unknown";
type SearchRow = WorkScope & {
  subagentId: string | null;
  id: number; query: string | null; at: number; finishedAt: number | null; retryAfterAt: number | null;
  status: SearchStatus; outcome: SearchOutcome; detail: string;
};
type IdentifiedSource = DiscoveredSource & { sourceId: string };
export type ResearchEvidence = SearchRow & { sources: IdentifiedSource[] };
type SourceStatus = "pending" | "read" | "cited" | "blocked" | "failed";
export type SourceAttempt = WorkScope & {
  subagentId: string | null;
  id: number; sourceId: string | null; operation: "read" | "cite";
  status: SourceStatus; at: number; finishedAt: number | null; detail: string;
  excerpt: string | null; accessedUrl: string | null; readId: number | null; reference: string | null;
};
export type SourceRecord = WorkScope & IdentifiedSource & {
  discoveries: { searchId: number; query: string | null; at: number | null }[];
  attempts: SourceAttempt[];
};

export function identifySource(scope: WorkScope, source: DiscoveredSource): IdentifiedSource {
  const identity = JSON.stringify([scope.agentId, scope.conversationId, scope.jobId, source.url]);
  return { ...source, sourceId: `src-${createHash("sha256").update(identity).digest("hex").slice(0, 32)}` };
}

const defaultLimit = 5;
export const unknownResearchOutcome = "The search outcome is unknown.";
const day = () => new Date().toISOString().slice(0, 10);
const file = () => path.join(fleetDirectory(), "research.db");

function privateResearchFile(create: boolean): string | null {
  const filename = file();
  if (create) fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  let fd: number;
  try {
    fd = fs.openSync(filename, (create ? fs.constants.O_CREAT : 0) | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600);
  } catch (error) {
    if (!create && error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
      throw new Error("Research storage must be a private local file.");
    }
  } finally {
    fs.closeSync(fd);
  }
  return filename;
}

function withResearchRead<T>(action: (db: Database.Database) => T, empty: () => T): T {
  const filename = privateResearchFile(false);
  if (!filename) return empty();
  const db = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    return db.transaction(() => action(db))();
  } finally { db.close(); }
}

type ResearchTable = "research_searches" | "research_source_attempts";

function hasAttribution(db: Database.Database, table: ResearchTable): boolean {
  return Boolean(db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='subagentId'").get(table));
}

function initializeResearch(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS research_policy (
        id INTEGER PRIMARY KEY CHECK(id=1),
        enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
        dailyLimit INTEGER NOT NULL CHECK(dailyLimit BETWEEN 1 AND 50)
      );
      CREATE TABLE IF NOT EXISTS research_searches (
        id INTEGER PRIMARY KEY,
        agentId TEXT NOT NULL, conversationId TEXT NOT NULL, jobId TEXT NOT NULL,
        query TEXT, day TEXT NOT NULL, at INTEGER NOT NULL, finishedAt INTEGER,
        status TEXT NOT NULL CHECK(status IN ('blocked','reserved','succeeded','failed')),
        detail TEXT NOT NULL, subagentId TEXT,
        outcome TEXT NOT NULL DEFAULT 'pending' CHECK(outcome IN ('not-dispatched','pending','confirmed','rejected','unknown')),
        retryAfterAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS research_day ON research_searches(day,status);
      CREATE INDEX IF NOT EXISTS research_agent ON research_searches(agentId,jobId);
      CREATE TABLE IF NOT EXISTS research_sources (
        searchId INTEGER NOT NULL REFERENCES research_searches(id),
        rank INTEGER NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, snippet TEXT NOT NULL,
        PRIMARY KEY(searchId,rank)
      );
      CREATE TABLE IF NOT EXISTS research_source_attempts (
        id INTEGER PRIMARY KEY,
        agentId TEXT NOT NULL, conversationId TEXT NOT NULL, jobId TEXT NOT NULL,
        sourceId TEXT, operation TEXT NOT NULL CHECK(operation IN ('read','cite')),
        status TEXT NOT NULL CHECK(status IN ('pending','read','cited','blocked','failed')),
        at INTEGER NOT NULL, finishedAt INTEGER, detail TEXT NOT NULL,
        excerpt TEXT, accessedUrl TEXT,
        readId INTEGER REFERENCES research_source_attempts(id), reference TEXT, subagentId TEXT
      );
      CREATE INDEX IF NOT EXISTS research_attempts_work ON research_source_attempts(agentId,jobId,id);
    `);
    for (const table of ["research_searches", "research_source_attempts"] as const) {
      if (!hasAttribution(db, table)) db.exec(`ALTER TABLE ${table} ADD COLUMN subagentId TEXT`);
    }
    const hasOutcome = Boolean(db.prepare("SELECT 1 FROM pragma_table_info('research_searches') WHERE name='outcome'").get());
    if (!hasOutcome) {
      db.exec("ALTER TABLE research_searches ADD COLUMN outcome TEXT NOT NULL DEFAULT 'pending' CHECK(outcome IN ('not-dispatched','pending','confirmed','rejected','unknown'))");
      db.exec("UPDATE research_searches SET outcome=CASE WHEN status='blocked' THEN 'not-dispatched' WHEN status='reserved' THEN 'pending' WHEN status='succeeded' THEN 'confirmed' WHEN detail LIKE 'The search outcome is unknown.%' THEN 'unknown' ELSE 'rejected' END");
    }
    const hasRetryAfter = Boolean(db.prepare("SELECT 1 FROM pragma_table_info('research_searches') WHERE name='retryAfterAt'").get());
    if (!hasRetryAfter) db.exec("ALTER TABLE research_searches ADD COLUMN retryAfterAt INTEGER");
  }).immediate();
}

function withResearchWrite<T>(action: (db: Database.Database) => T): T {
  const filename = privateResearchFile(true);
  if (!filename) throw new Error("Research storage is unavailable.");
  const db = new Database(filename, { fileMustExist: true });
  try {
    db.pragma("foreign_keys = ON");
    initializeResearch(db);
    return action(db);
  } finally { db.close(); }
}

function allowance(db: Database.Database, utcDay: string) {
  const policy = db.prepare<[], { enabled: number; dailyLimit: number }>("SELECT enabled,dailyLimit FROM research_policy WHERE id=1").get();
  const used = db.prepare<[string], { count: number }>(
    "SELECT COUNT(*) AS count FROM research_searches WHERE day=? AND status<>'blocked'",
  ).get(utcDay)?.count ?? 0;
  const enabled = !!policy?.enabled, dailyLimit = policy?.dailyLimit ?? defaultLimit;
  return { enabled, dailyLimit, reservedToday: used, available: enabled ? Math.max(0, dailyLimit - used) : 0 };
}

export function researchAllowance() {
  return withResearchRead(db => allowance(db, day()),
    () => ({ enabled: false, dailyLimit: defaultLimit, reservedToday: 0, available: 0 }));
}

export function saveResearchAllowance(enabled: unknown, dailyLimit: unknown) {
  if (typeof enabled !== "boolean" || typeof dailyLimit !== "number" ||
      !Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 50) {
    throw new Error("Choose whether to enable ordinary research and a daily limit of 1–50 requests.");
  }
  withResearchWrite(db => db.prepare(`INSERT INTO research_policy(id,enabled,dailyLimit) VALUES(1,?,?)
    ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,dailyLimit=excluded.dailyLimit`).run(Number(enabled), dailyLimit));
}

export function reserveResearch(scope: WorkScope, query: string | null, unavailable?: string, subagentId?: string) {
  return withResearchWrite(db => db.transaction(() => {
    const utcDay = day(), current = allowance(db, utcDay), at = Date.now();
    const priorUnresolved = query === null ? undefined : db.prepare<[string,string,string,string,number], { id: number; outcome: SearchOutcome; retryAfterAt: number | null }>(
      `SELECT id,outcome,retryAfterAt FROM research_searches WHERE agentId=? AND conversationId=? AND jobId=? AND query IS ?
       AND (status='reserved' OR (status='failed' AND (outcome='unknown' OR retryAfterAt>?))) ORDER BY id DESC LIMIT 1`,
    ).get(scope.agentId, scope.conversationId, scope.jobId, query, at);
    const blocker = query === null ? "Enter a valid public business search query."
      : priorUnresolved ? priorUnresolved.retryAfterAt !== null && priorUnresolved.retryAfterAt > at
        ? "A previous search for this exact query is still within the provider retry window. Wait before repeating."
        : "A previous search for this exact query has an unknown outcome. Review it before repeating."
      : !current.enabled ? "Ordinary research is not authorized. Enable the shared allowance in Connectors."
      : unavailable ?? (current.available === 0 ? "The shared daily research allowance is exhausted." : undefined);
    const result = db.prepare(`INSERT INTO research_searches(agentId,conversationId,jobId,subagentId,query,day,at,finishedAt,status,detail,outcome,retryAfterAt)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)`).run(scope.agentId, scope.conversationId, scope.jobId, subagentId ?? null, query, utcDay, at,
      blocker ? at : null, blocker ? "blocked" : "reserved", blocker ?? "One request reserved; outcome not yet confirmed.", blocker ? "not-dispatched" : "pending");
    return blocker ? { status: "blocked", id: result.lastInsertRowid, detail: blocker } as const
      : { status: "reserved", id: result.lastInsertRowid } as const;
  }).immediate());
}

type Outcome = { status: "succeeded"; sources: DiscoveredSource[] } | { status: "failed"; detail: string; outcome?: "not-dispatched" | "rejected" | "unknown"; retryAfterAt?: number };

export function finishResearch(id: number | bigint, outcome: Outcome) {
  withResearchWrite(db => db.transaction(() => {
    const detail = outcome.status === "succeeded" ? `${outcome.sources.length} search results discovered.` : outcome.detail;
    const classification = outcome.status === "failed" ? outcome.outcome ?? "rejected" : "confirmed";
    const updated = db.prepare("UPDATE research_searches SET status=?,detail=?,finishedAt=?,outcome=?,retryAfterAt=? WHERE id=? AND status='reserved'")
      .run(outcome.status, detail, Date.now(), classification, outcome.status === "failed" ? outcome.retryAfterAt ?? null : null, id);
    if (updated.changes !== 1) throw new Error("Search reservation is unavailable.");
    if (outcome.status === "succeeded") {
      const insert = db.prepare("INSERT INTO research_sources(searchId,rank,title,url,snippet) VALUES(?,?,?,?,?)");
      outcome.sources.forEach((source, rank) => insert.run(id, rank, source.title, source.url, source.snippet));
    }
  }).immediate());
}

function discoveryArgs(agentId: string, jobIds?: readonly string[], conversationId?: string) {
  return { agent: agentId, jobs: jobIds === undefined ? null : JSON.stringify(jobIds), conversation: conversationId ?? null };
}

function readDiscoveries(db: Database.Database, args: ReturnType<typeof discoveryArgs>) {
  return db.prepare<typeof args, DiscoveredSource & { searchId: number }>(
    `SELECT s.searchId,s.title,s.url,s.snippet FROM research_sources s JOIN research_searches r ON r.id=s.searchId
     WHERE r.agentId=@agent
       ${args.jobs === null ? "" : "AND r.jobId IN (SELECT value FROM json_each(@jobs))"}
       ${args.conversation === null ? "" : "AND r.conversationId=@conversation"}
     ORDER BY s.searchId,s.rank`,
  ).all(args);
}

function readResearch(db: Database.Database, agentId: string, jobIds?: readonly string[]): ResearchEvidence[] {
  const args = discoveryArgs(agentId, jobIds);
  const attribution = hasAttribution(db, "research_searches") ? "subagentId" : "NULL AS subagentId";
  const searches = db.prepare<{ agent: string; jobs: string | null }, SearchRow>(
    `SELECT id,agentId,conversationId,jobId,${attribution},query,at,finishedAt,status,outcome,retryAfterAt,detail FROM research_searches
     WHERE agentId=@agent AND (@jobs IS NULL OR jobId IN (SELECT value FROM json_each(@jobs))) ORDER BY id DESC`,
  ).all(args);
  const bySearch = new Map<number, DiscoveredSource[]>();
  for (const { searchId, ...source } of readDiscoveries(db, args)) {
    const entries = bySearch.get(searchId) ?? [];
    entries.push(source);
    bySearch.set(searchId, entries);
  }
  return searches.map(search => ({ ...search, sources: (bySearch.get(search.id) ?? []).map(source => identifySource(search, source)) }));
}

export function researchEvidence(agentId: string, jobIds?: readonly string[]): ResearchEvidence[] {
  return withResearchRead(db => readResearch(db, agentId, jobIds), () => []);
}

function readSources(db: Database.Database, agentId: string, jobIds?: readonly string[],
  searches = readResearch(db, agentId, jobIds)) {
  const sources = new Map<string, SourceRecord>();
  for (const search of [...searches].reverse()) {
    for (const source of search.sources) {
      const existing = sources.get(source.sourceId);
      const discovery = { searchId: search.id, query: search.query, at: search.finishedAt };
      if (existing) {
        if (!existing.discoveries.some(item => item.searchId === search.id)) existing.discoveries.push(discovery);
      } else sources.set(source.sourceId, {
        ...source, agentId, conversationId: search.conversationId, jobId: search.jobId,
        discoveries: [discovery], attempts: [],
      });
    }
  }
  const attemptsTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='research_source_attempts'").get();
  const attribution = hasAttribution(db, "research_source_attempts") ? "subagentId" : "NULL AS subagentId";
  const attempts = !attemptsTable && !hasAttribution(db, "research_searches") ? []
    : db.prepare<{ agent: string; jobs: string | null }, SourceAttempt>(
      `SELECT id,agentId,conversationId,jobId,${attribution},sourceId,operation,status,at,finishedAt,detail,excerpt,accessedUrl,readId,reference
       FROM research_source_attempts
       WHERE agentId=@agent AND (@jobs IS NULL OR jobId IN (SELECT value FROM json_each(@jobs))) ORDER BY id`,
    ).all({ agent: agentId, jobs: jobIds === undefined ? null : JSON.stringify(jobIds) });
  const unassociated: SourceAttempt[] = [];
  for (const attempt of attempts) {
    const source = attempt.sourceId && sources.get(attempt.sourceId);
    if (source && source.jobId === attempt.jobId && source.conversationId === attempt.conversationId) source.attempts.push(attempt);
    else unassociated.push(attempt);
  }
  return { sources: [...sources.values()], unassociated };
}

export function sourceEvidence(agentId: string, jobIds?: readonly string[]) {
  return withResearchRead(db => readSources(db, agentId, jobIds), () => ({ sources: [], unassociated: [] }));
}

export function researchAndSourceEvidence(agentId: string, jobIds: readonly string[]) {
  const empty = { research: [], sources: { sources: [], unassociated: [] } };
  if (!jobIds.length) return empty;
  return withResearchRead(db => {
    const research = readResearch(db, agentId, jobIds);
    try {
      return { research, sources: readSources(db, agentId, jobIds, research) };
    } catch {
      return { research, sources: null };
    }
  }, () => empty);
}

function scopedSources(db: Database.Database, scope: WorkScope): IdentifiedSource[] {
  const sources = new Map<string, IdentifiedSource>();
  for (const { searchId: _searchId, ...discovery } of readDiscoveries(db, discoveryArgs(scope.agentId, [scope.jobId], scope.conversationId))) {
    const source = identifySource(scope, discovery);
    if (!sources.has(source.sourceId)) sources.set(source.sourceId, source);
  }
  return [...sources.values()];
}

function insertAttempt(db: Database.Database, scope: WorkScope, sourceId: string | null,
  operation: SourceAttempt["operation"], status: SourceStatus, detail: string, subagentId: string | undefined,
  reference?: { readId: number; text: string }) {
  const at = Date.now();
  return Number(db.prepare(`INSERT INTO research_source_attempts
    (agentId,conversationId,jobId,subagentId,sourceId,operation,status,at,finishedAt,detail,readId,reference)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(scope.agentId, scope.conversationId, scope.jobId, subagentId ?? null, sourceId, operation,
    status, at, status === "pending" ? null : at, detail, reference?.readId ?? null, reference?.text ?? null).lastInsertRowid);
}

export function reserveSourceRead(scope: WorkScope, requestedId: string | null, subagentId?: string) {
  return withResearchWrite(db => db.transaction(() => {
    const sources = scopedSources(db, scope);
    const source = sources.find(source => source.sourceId === requestedId);
    const count = db.prepare<WorkScope, number>(`SELECT COUNT(*) FROM research_source_attempts
      WHERE agentId=@agentId AND conversationId=@conversationId AND jobId=@jobId AND operation='read'`).pluck().get(scope) ?? 0;
    const blocker = !allowance(db, day()).enabled ? "Ordinary research is not authorized."
      : !source ? "Choose a source identity discovered by this job."
      : count >= 8
        ? "This job's page read limit is exhausted." : null;
    if (blocker || !source) {
      const detail = blocker ?? "Source unavailable.";
      const readId = insertAttempt(db, scope, source?.sourceId ?? null, "read", "blocked", detail, subagentId);
      return { status: "blocked", detail, readId } as const;
    }
    const id = insertAttempt(db, scope, source.sourceId, "read", "pending", "Access outcome unconfirmed.", subagentId);
    return { status: "pending", id, source, permittedUrls: sources.map(source => source.url) } as const;
  }).immediate());
}

type ReadOutcome = { status: "read"; excerpt: string; accessedUrl: string } |
  { status: "blocked" | "failed"; detail: string };

export function finishSourceRead(id: number, outcome: ReadOutcome) {
  withResearchWrite(db => {
    const detail = outcome.status === "read" ? "Captured page text for the agent." : outcome.detail;
    const updated = db.prepare(`UPDATE research_source_attempts SET status=?,detail=?,finishedAt=?,excerpt=?,accessedUrl=?
      WHERE id=? AND operation='read' AND status='pending'`).run(outcome.status, detail, Date.now(),
      outcome.status === "read" ? outcome.excerpt : null, outcome.status === "read" ? outcome.accessedUrl : null, id);
    if (updated.changes !== 1) throw new Error("Page read reservation is unavailable.");
  });
}

export function citeSource(scope: WorkScope, requestedId: string | null, readId: number | null, reference: string | null, subagentId?: string) {
  return withResearchWrite(db => db.transaction(() => {
    const sources = scopedSources(db, scope);
    const source = sources.find(source => source.sourceId === requestedId);
    const read = source && db.prepare<WorkScope & { sourceId: string; readId: number | null }, { id: number }>(
      `SELECT id FROM research_source_attempts WHERE id=@readId AND agentId=@agentId AND conversationId=@conversationId
       AND jobId=@jobId AND sourceId=@sourceId AND operation='read' AND status='read'`,
    ).get({ ...scope, sourceId: source.sourceId, readId });
    const count = db.prepare<WorkScope & { ids: string }, number>(`SELECT COUNT(*) FROM research_source_attempts
      WHERE agentId=@agentId AND conversationId=@conversationId AND jobId=@jobId AND status='cited'
        AND sourceId IN (SELECT value FROM json_each(@ids))`).pluck().get({ ...scope, ids: JSON.stringify(sources.map(source => source.sourceId)) }) ?? 0;
    const blocker = !allowance(db, day()).enabled ? "Ordinary research is not authorized."
      : !source ? "Choose a source identity discovered by this job."
      : !read ? "Choose the exact readId of a confirmed page read for this source in this job."
      : !reference ? "Provide the specific passage or claim being referenced."
      : count >= 30
        ? "This job's reference limit is exhausted." : null;
    if (blocker || !source || !read || !reference) {
      const detail = blocker ?? "Reference unavailable.";
      const referenceId = insertAttempt(db, scope, source?.sourceId ?? null, "cite", "blocked", detail, subagentId);
      return { status: "blocked", detail, referenceId };
    }
    const id = insertAttempt(db, scope, source.sourceId, "cite", "cited", "Agent explicitly referenced a confirmed page read.", subagentId,
      { readId: read.id, text: reference });
    return { status: "cited", sourceId: source.sourceId, readId: read.id, referenceId: id, marker: `[[source:${source.sourceId}]]` };
  }).immediate());
}
