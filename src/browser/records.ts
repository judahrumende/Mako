import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { createHash, randomUUID } from "node:crypto";
import { publicBrowserUrl } from "./network.js";

export type BrowserScope = { agentId: string; jobId: string };
export type BrowserGrant = BrowserScope & { id: string; url: string; method: "POST"; state: "approved" | "submitted" | "confirmed" | "uncertain"; receipt: string | null };

export function openBrowserRecords(): Database.Database {
  const dir = path.join(fleetDirectory(), "browser");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new Database(path.join(dir, "records.db"));
  db.pragma("journal_mode = WAL");
  db.transaction(() => {
    const version = db.pragma("user_version", { simple: true }) as number;
    if (version > 5) throw new Error("Browser records are newer than this runtime.");
    if (version === 0) {
      db.exec(`CREATE TABLE grants (
        id TEXT PRIMARY KEY, agentId TEXT NOT NULL, jobId TEXT NOT NULL, url TEXT NOT NULL,
        method TEXT NOT NULL, state TEXT NOT NULL, receipt TEXT, createdAt INTEGER NOT NULL
      );
      CREATE TABLE actions (
        id TEXT PRIMARY KEY, agentId TEXT NOT NULL, jobId TEXT NOT NULL, generation INTEGER NOT NULL,
        action TEXT NOT NULL, outcome TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE TABLE teaching (
        id TEXT PRIMARY KEY, agentId TEXT NOT NULL, jobId TEXT NOT NULL, state TEXT NOT NULL,
        startedAt INTEGER NOT NULL, endedAt INTEGER
      );
      PRAGMA user_version = 1;`);
    }
    if (version < 2) {
      db.exec("ALTER TABLE grants ADD COLUMN receiptHash TEXT; PRAGMA user_version = 2;");
    }
    if (version < 3) {
      db.exec(`CREATE TABLE browser_checkpoints (
        agentId TEXT NOT NULL, jobId TEXT NOT NULL, url TEXT, stage TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY(agentId,jobId)
      );
      CREATE TABLE registration_requests (
        id TEXT PRIMARY KEY, agentId TEXT NOT NULL, jobId TEXT NOT NULL, url TEXT NOT NULL,
        receipt TEXT NOT NULL, state TEXT NOT NULL, grantId TEXT, at INTEGER NOT NULL
      );
      PRAGMA user_version = 3;`);
    }
    if (version < 4) {
      db.exec(`CREATE TABLE browser_queue (
        id TEXT PRIMARY KEY, agentId TEXT NOT NULL, jobId TEXT NOT NULL, pid INTEGER NOT NULL,
        priority INTEGER NOT NULL, requestedAt INTEGER NOT NULL
      );
      PRAGMA user_version = 4;`);
    }
    if (version < 5) {
      db.exec(`ALTER TABLE teaching ADD COLUMN site TEXT;
        ALTER TABLE teaching ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';
        UPDATE teaching SET state='discarded', endedAt=COALESCE(endedAt, startedAt)
          WHERE state IN ('recording','proposed');
        CREATE INDEX teaching_scope ON teaching(agentId,jobId,state,startedAt);
        PRAGMA user_version = 5;`);
    }

  }).immediate();
  return db;
}

// Call only after the owner has approved this exact registration endpoint for this Job.
export function approveBrowserRegistration(scope: BrowserScope, endpoint: string, expectedReceipt?: string): string {
  const url = publicBrowserUrl(endpoint);
  if (url.search || /(?:pay|purchase|checkout|billing|transfer|send|mail|order|subscribe|login|log-in|signin|sign-in|session|authenticate|logout)/i.test(url.pathname)) {
    throw new Error("This endpoint requires its existing approval workflow.");
  }
  const db = openBrowserRecords();
  try {
    const id = randomUUID();
    if (expectedReceipt && (expectedReceipt.length > 120 || expectedReceipt.length < 5)) throw new Error("Invalid receipt text.");
    const receiptHash = expectedReceipt ? createHash("sha256").update(expectedReceipt).digest("hex") : null;
    db.prepare("INSERT INTO grants (id,agentId,jobId,url,method,state,receipt,createdAt,receiptHash) VALUES (?,?,?,?,'POST','approved',NULL,?,?)")
      .run(id, scope.agentId, scope.jobId, url.href, Date.now(), receiptHash);
    return id;
  } finally { db.close(); }
}

export function requestBrowserRegistration(scope: BrowserScope, endpoint: string, receipt: string): string {
  const url = publicBrowserUrl(endpoint);
  if (url.search || /(?:pay|purchase|checkout|billing|transfer|send|mail|order|subscribe|login|log-in|signin|sign-in|session|authenticate|logout)/i.test(url.pathname) ||
    receipt.length < 5 || receipt.length > 120 || /[\r\n]/.test(receipt)) throw new Error("Unsupported registration request.");
  const db = openBrowserRecords();
  try {
    const existing = db.prepare<[string,string,string,string], { id: string }>(
      "SELECT id FROM registration_requests WHERE agentId=? AND jobId=? AND url=? AND receipt=? AND state IN ('pending','approved')"
    ).get(scope.agentId, scope.jobId, url.href, receipt);
    if (existing) return existing.id;
    const id = randomUUID();
    db.prepare("INSERT INTO registration_requests VALUES (?,?,?,?,?,'pending',NULL,?)")
      .run(id, scope.agentId, scope.jobId, url.href, receipt, Date.now());
    return id;
  } finally { db.close(); }
}

export function browserRegistrationRequests(agentId: string, jobId: string) {
  const db = openBrowserRecords();
  try {
    return db.prepare("SELECT id,url,receipt,state,grantId,at FROM registration_requests WHERE agentId=? AND jobId=? ORDER BY at DESC LIMIT 20")
      .all(agentId, jobId);
  } finally { db.close(); }
}

// The owner-facing route must authenticate and check the current job before calling.
export function decideBrowserRegistration(scope: BrowserScope, id: string, approve: boolean) {
  const db = openBrowserRecords();
  try {
    return db.transaction(() => {
      const row = db.prepare<[string,string,string], { url: string; receipt: string }>(
        "SELECT url,receipt FROM registration_requests WHERE id=? AND agentId=? AND jobId=? AND state='pending'"
      ).get(id, scope.agentId, scope.jobId);
      if (!row) throw new Error("Registration request is no longer pending.");
      const grantId = approve ? randomUUID() : null;
      if (grantId) {
        const hash = createHash("sha256").update(row.receipt).digest("hex");
        db.prepare("INSERT INTO grants (id,agentId,jobId,url,method,state,receipt,createdAt,receiptHash) VALUES (?,?,?,?,'POST','approved',NULL,?,?)")
          .run(grantId, scope.agentId, scope.jobId, row.url, Date.now(), hash);
      }
      db.prepare("UPDATE registration_requests SET state=?,grantId=? WHERE id=?").run(approve ? "approved" : "declined", grantId, id);
      return { grantId };
    }).immediate();
  } finally { db.close(); }
}

// The owner or current Chief may reprioritise an already queued Job.
export function prioritiseBrowserJob(scope: BrowserScope, priority: number): boolean {
  if (!Number.isInteger(priority) || priority < 0 || priority > 10) throw new Error("Priority must be between 0 and 10.");
  const db = openBrowserRecords();
  try {
    return db.prepare("UPDATE browser_queue SET priority=? WHERE agentId=? AND jobId=?")
      .run(priority, scope.agentId, scope.jobId).changes > 0;
  } finally { db.close(); }
}
