import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import type { FileWorkScope } from "./conversation-files.js";

export type DiscoveredSource = { title: string; url: string; snippet: string };
type SearchStatus = "blocked" | "reserved" | "succeeded" | "failed";
type SearchRow = FileWorkScope & {
  id: number; query: string | null; at: number; finishedAt: number | null;
  status: SearchStatus; detail: string;
};
export type ResearchEvidence = SearchRow & { sources: DiscoveredSource[] };

const defaultLimit = 5;
const day = () => new Date().toISOString().slice(0, 10);
const file = () => path.join(fleetDirectory(), "research.db");

function withResearch<T>(action: (db: Database.Database) => T): T {
  fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(file(), fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
      throw new Error("Research storage must be a private local file.");
    }
  } finally {
    fs.closeSync(fd);
  }
  const db = new Database(file());
  try {
    db.pragma("foreign_keys = ON");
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
        detail TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS research_day ON research_searches(day,status);
      CREATE INDEX IF NOT EXISTS research_agent ON research_searches(agentId,jobId);
      CREATE TABLE IF NOT EXISTS research_sources (
        searchId INTEGER NOT NULL REFERENCES research_searches(id),
        rank INTEGER NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, snippet TEXT NOT NULL,
        PRIMARY KEY(searchId,rank)
      );
    `);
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
  if (!fs.existsSync(file())) return { enabled: false, dailyLimit: defaultLimit, reservedToday: 0, available: 0 };
  return withResearch(db => db.transaction(() => allowance(db, day()))());
}

export function saveResearchAllowance(enabled: unknown, dailyLimit: unknown) {
  if (typeof enabled !== "boolean" || typeof dailyLimit !== "number" ||
      !Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 50) {
    throw new Error("Choose whether to enable ordinary research and a daily limit of 1–50 requests.");
  }
  withResearch(db => db.prepare(`INSERT INTO research_policy(id,enabled,dailyLimit) VALUES(1,?,?)
    ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,dailyLimit=excluded.dailyLimit`).run(Number(enabled), dailyLimit));
}

export function reserveResearch(scope: FileWorkScope, query: string | null, unavailable?: string) {
  return withResearch(db => db.transaction(() => {
    const utcDay = day(), current = allowance(db, utcDay), at = Date.now();
    const blocker = query === null ? "Enter a valid public business search query."
      : !current.enabled ? "Ordinary research is not authorized. Enable the shared allowance in Connectors."
      : unavailable ?? (current.available === 0 ? "The shared daily research allowance is exhausted." : undefined);
    const result = db.prepare(`INSERT INTO research_searches(agentId,conversationId,jobId,query,day,at,finishedAt,status,detail)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(scope.agentId, scope.conversationId, scope.jobId, query, utcDay, at,
      blocker ? at : null, blocker ? "blocked" : "reserved", blocker ?? "One request reserved; outcome not yet confirmed.");
    return blocker ? { status: "blocked", detail: blocker } as const
      : { status: "reserved", id: result.lastInsertRowid } as const;
  }).immediate());
}

type Outcome = { status: "succeeded"; sources: DiscoveredSource[] } | { status: "failed"; detail: string };

export function finishResearch(id: number | bigint, outcome: Outcome) {
  withResearch(db => db.transaction(() => {
    const detail = outcome.status === "succeeded" ? `${outcome.sources.length} search results discovered.` : outcome.detail;
    const updated = db.prepare("UPDATE research_searches SET status=?,detail=?,finishedAt=? WHERE id=? AND status='reserved'")
      .run(outcome.status, detail, Date.now(), id);
    if (updated.changes !== 1) throw new Error("Search reservation is unavailable.");
    if (outcome.status === "succeeded") {
      const insert = db.prepare("INSERT INTO research_sources(searchId,rank,title,url,snippet) VALUES(?,?,?,?,?)");
      outcome.sources.forEach((source, rank) => insert.run(id, rank, source.title, source.url, source.snippet));
    }
  }).immediate());
}

export function researchEvidence(agentId: string, jobIds?: readonly string[]): ResearchEvidence[] {
  if (!fs.existsSync(file())) return [];
  return withResearch(db => db.transaction(() => {
    const searches = db.prepare<{ agent: string; jobs: string | null }, SearchRow>(
      `SELECT id,agentId,conversationId,jobId,query,at,finishedAt,status,detail FROM research_searches
       WHERE agentId=@agent AND (@jobs IS NULL OR jobId IN (SELECT value FROM json_each(@jobs))) ORDER BY id DESC`,
    ).all({ agent: agentId, jobs: jobIds === undefined ? null : JSON.stringify(jobIds) });
    const sources = db.prepare<[number], DiscoveredSource>("SELECT title,url,snippet FROM research_sources WHERE searchId=? ORDER BY rank");
    return searches.map(search => ({ ...search, sources: sources.all(search.id) }));
  })());
}
