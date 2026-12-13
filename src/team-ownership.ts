import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, fleetDirectory, loadAgent } from "./local-config.js";
import { requireMandate } from "./operating-mandate.js";
import { conversationMessageId } from "./state/jobs.js";

const original = "chief-of-staff";
type Responsibility = { workerId: string; managerId: string; revision: number };

export function isChief(id: string) {
  return id === original || loadAgent(agentDirectory(id)).teamChief === true;
}

function ledger<T>(write: true, action: (db: Database.Database) => T): T;
function ledger<T>(write: false, action: (db: Database.Database) => T): T | undefined;
function ledger<T>(write: boolean, action: (db: Database.Database) => T) {
  const file = path.join(fleetDirectory(), "teams.db");
  if (write) fs.closeSync(fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600));
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat && !write) return;
  if (!stat) throw new Error("Team ledger unavailable.");
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid Team ledger.");
  const db = new Database(file, { readonly: !write, fileMustExist: true });
  try {
    if (!write) return action(db);
    db.exec(`CREATE TABLE IF NOT EXISTS transfers (
      revision INTEGER PRIMARY KEY, workerId TEXT NOT NULL, managerId TEXT NOT NULL,
      previousRevision INTEGER NOT NULL, transferredAt INTEGER NOT NULL,
      UNIQUE(workerId, previousRevision)
    );
    CREATE INDEX IF NOT EXISTS team_history ON transfers(workerId,revision);
    CREATE TABLE IF NOT EXISTS help_requests (
      id TEXT PRIMARY KEY, requester TEXT NOT NULL, managerId TEXT NOT NULL,
      workerId TEXT NOT NULL, revision INTEGER NOT NULL, task TEXT NOT NULL
    )`);
    return db.transaction(() => action(db)).immediate();
  } finally { db.close(); }
}

function latest(db: Database.Database, workerId: string) {
  return db.prepare<[string], Responsibility>(`SELECT workerId,managerId,revision FROM transfers
    WHERE workerId=? ORDER BY revision DESC LIMIT 1`).get(workerId);
}

function legacy(workerId: string): Responsibility {
  if (isChief(workerId)) throw new Error("Select a Worker, not a Chief.");
  return { workerId, managerId: original, revision: 0 };
}

export function workerResponsibility(workerId: string) {
  return ledger(false, db => latest(db, workerId)) ?? legacy(workerId);
}

export function teamRevision() {
  return ledger(false, db => db.prepare<[], { revision: number | null }>("SELECT MAX(revision) AS revision FROM transfers").get()?.revision) ?? 0;
}

export function manages(managerId: string, workerId: string) {
  try { return workerResponsibility(workerId).managerId === managerId; }
  catch { return false; }
}

export function currentManagerTurn(db: Database.Database, managerId: string, jobId: string, current: Responsibility) {
  const revision = db.prepare("SELECT teamRevision FROM chief_messages WHERE id=?").pluck().get(conversationMessageId(jobId));
  return managerId === current.managerId && typeof revision === "number" && revision >= current.revision;
}

export function requireManager(db: Database.Database, managerId: string, jobId: string, workerId: string) {
  const current = workerResponsibility(workerId);
  if (!currentManagerTurn(db, managerId, jobId, current)) {
    throw new Error(`Only the responsible Chief (${current.managerId}) may direct this Worker in a current conversation turn.`);
  }
}

export function withTeamLock<T>(action: () => T) {
  return ledger(true, action);
}

type HelpRequest = { id: string; requester: string; workerId: string; task: string };

export function requestTeamHelp(request: HelpRequest, beforeEffect: () => void) {
  return ledger(true, db => {
    const { id, requester, workerId, task } = request;
    const { managerId, revision } = latest(db, workerId) ?? legacy(workerId);
    if (!isChief(requester) || requester === managerId) throw new Error("Choose a Worker from another Team.");
    const prior = db.prepare<[string], Responsibility>("SELECT * FROM help_requests WHERE id=?").get(id);
    if (prior && prior.revision !== revision) throw new Error("Worker responsibility changed. Review the original request.");
    if (!prior) {
      beforeEffect();
      requireMandate("manageTeams");
      db.prepare("INSERT INTO help_requests (id,requester,managerId,workerId,revision,task) VALUES (?,?,?,?,?,?)")
        .run(id, requester, managerId, workerId, revision, task);
    }
    return { id, managerId, state: "requested" };
  });
}

export function recentTeamRequests(managerId: string) {
  return ledger(false, db => db.prepare<[string], HelpRequest>(`
    SELECT id,requester,workerId,task FROM help_requests h WHERE managerId=?
    AND NOT EXISTS (SELECT 1 FROM transfers WHERE workerId=h.workerId AND revision>h.revision)
    ORDER BY rowid DESC LIMIT 10`).all(managerId)) ?? [];
}

export function transferWorker({ expected, managerId }: { expected: Responsibility; managerId: string }) {
  const { workerId } = expected;
  return ledger(true, db => {
    const current = latest(db, workerId) ?? legacy(workerId);
    if (current.revision !== expected.revision || current.managerId !== expected.managerId) {
      if (current.managerId === managerId && db.prepare("SELECT 1 FROM transfers WHERE revision=? AND previousRevision=?")
        .get(current.revision, expected.revision)) return current;
      throw new Error("Worker responsibility changed. Reload the Team.");
    }
    if (!isChief(managerId)) throw new Error("Select a managing Chief.");
    loadAgent(agentDirectory(managerId));
    if (current.managerId === managerId) return current;
    requireMandate("manageTeams");
    return db.prepare<[string, string, number, number], Responsibility>(`INSERT INTO transfers
      (workerId,managerId,previousRevision,transferredAt) VALUES (?,?,?,?) RETURNING workerId,managerId,revision`)
      .get(workerId, managerId, current.revision, Date.now())!;
  });
}
