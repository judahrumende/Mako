import { workerWorkStopped } from "./worker-retirement-state.js";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, fleetDirectory, loadAgent, stateFile } from "./local-config.js";
import { agentIds, isAgentId } from "./fleet-paths.js";
import { redactTeamRequests } from "../scripts/team-request-privacy.mjs";
import { activeMandate, MandateError, requireChiefDispatch, requireDispatch, requireMandate, withUsdReservation } from "./operating-mandate.js";
import { approvedModelSpending } from "./inference/approved-model-spending.js";
import { businessSalesStatus } from "./integrations/business-sales.js";
import { checkMonthlySpendingReservation, checkSpendingReservation } from "./state/provider-usage.js";
import { requireExecutionHost } from "./state/fleet-state.js";
import { readAgentSnapshot } from "./state/agent-snapshot.js";
import { conversationMessageId } from "./state/jobs.js";

const original = "chief-of-staff";
type Responsibility = { workerId: string; managerId: string; revision: number; promotionRevision?: number };
type Team = { managerId: string; workers: readonly string[] };
type Promotion = { firstChief: string; secondChief: string; revision: number; promotedAt: number };

export function isChief(id: string, config?: Pick<ReturnType<typeof loadAgent>, "teamChief">) {
  return id === original || (config ?? loadAgent(agentDirectory(id))).teamChief === true;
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
    if (!write) return db.transaction(() => action(db))();
    if (stat.size === 0) db.pragma("user_version=1");
    db.exec(`CREATE TABLE IF NOT EXISTS transfers (
      revision INTEGER PRIMARY KEY, workerId TEXT NOT NULL, managerId TEXT NOT NULL,
      previousRevision INTEGER NOT NULL, transferredAt INTEGER NOT NULL,
      UNIQUE(workerId, previousRevision)
    );
    CREATE INDEX IF NOT EXISTS team_history ON transfers(workerId,revision);
    CREATE TABLE IF NOT EXISTS sole_manager (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), managerId TEXT NOT NULL, revision INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS retained_workers (workerId TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS chief_promotion (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), requestHash TEXT NOT NULL,
      firstChief TEXT NOT NULL, secondChief TEXT NOT NULL, revision INTEGER NOT NULL, promotedAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS handovers (
      delegationId TEXT PRIMARY KEY, workerId TEXT NOT NULL, messageId TEXT NOT NULL,
      revision INTEGER NOT NULL, queuedRevision INTEGER, notified INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS team_topics (
      id TEXT PRIMARY KEY, requester TEXT NOT NULL, managerId TEXT NOT NULL,
      workerId TEXT NOT NULL, revision INTEGER NOT NULL, topic TEXT NOT NULL
    )`);
    const unversioned = db.pragma("user_version", { simple: true }) === 0;
    if (unversioned || db.prepare("SELECT 1 FROM sqlite_master WHERE name='help_requests'").get()) {
      for (const id of agentIds()) {
        const agent = new Database(stateFile(agentDirectory(id)), { fileMustExist: true });
        try { redactTeamRequests(agent, "agent"); } finally { agent.close(); }
      }
      redactTeamRequests(db, "ledger");
      if (unversioned) db.pragma("user_version=1");
    }
    return db.transaction(() => action(db)).immediate();
  } finally { db.close(); }
}

function latest(db: Database.Database, workerId: string) {
  return db.prepare<[string], Responsibility>(`SELECT workerId,managerId,revision FROM transfers
    WHERE workerId=? ORDER BY revision DESC LIMIT 1`).get(workerId);
}

function initialResponsibility(workerId: string, db?: Database.Database): Responsibility {
  if (isChief(workerId)) throw new Error("Select a Worker, not a Chief.");
  const split = db && promotion(db);
  if (split) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='retained_workers'").get()) {
      const retained = db.prepare<[string], Responsibility>(`SELECT workerId,managerId,revision
        FROM retained_workers CROSS JOIN sole_manager WHERE workerId=?`).get(workerId);
      if (retained) return { ...retained, promotionRevision: split.revision };
    }
    return { workerId, managerId: split.firstChief, revision: split.revision };
  }
  if (db?.prepare("SELECT 1 FROM sqlite_master WHERE name='sole_manager'").get()) {
    const sole = db.prepare<[], Pick<Responsibility, "managerId" | "revision">>("SELECT managerId,revision FROM sole_manager").get();
    if (sole) return { workerId, ...sole };
  }
  return { workerId, managerId: original, revision: 0 };
}

function responsibility(db: Database.Database, workerId: string) {
  return latest(db, workerId) ?? initialResponsibility(workerId, db);
}

export function workerResponsibilityInLedger(db: Database.Database, workerId: string) {
  return responsibility(db, workerId);
}

export function workerResponsibility(workerId: string) {
  return ledger(false, db => responsibility(db, workerId)) ?? initialResponsibility(workerId);
}

export function teamDirectory() {
  return ledger(false, db => {
    const split = promotion(db);
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE name=?");
    const sole = exists.get("sole_manager") ? db.prepare<[], { managerId: string }>("SELECT managerId FROM sole_manager").get() : undefined;
    const managers = new Map<string, string>();
    if (split && sole && exists.get("retained_workers")) {
      for (const { workerId } of db.prepare<[], { workerId: string }>("SELECT workerId FROM retained_workers").iterate()) {
        managers.set(workerId, sole.managerId);
      }
    }
    for (const { workerId, managerId } of db.prepare<[], Responsibility>(`
      SELECT t.workerId,t.managerId,t.revision FROM transfers t
      JOIN (SELECT MAX(revision) AS revision FROM transfers GROUP BY workerId) USING(revision)`).iterate()) {
      managers.set(workerId, managerId);
    }
    const defaultManager = split?.firstChief ?? sole?.managerId ?? original;
    const chiefs = new Set(split ? [split.firstChief, split.secondChief] : [defaultManager]);
    if (split) {
      for (const { managerId } of db.prepare<[number], { managerId: string }>(`
        SELECT managerId FROM transfers WHERE revision > ? GROUP BY managerId ORDER BY MIN(revision)
      `).iterate(split.revision)) chiefs.add(managerId);
    }
    for (const managerId of managers.values()) chiefs.add(managerId);
    return { promoted: !!split, defaultManager, managers, teamChiefs: [...chiefs] };
  }) ?? { promoted: false, defaultManager: original, managers: new Map<string, string>(), teamChiefs: [original] };
}

function latestRevision(db: Database.Database) {
  return db.prepare<[], { revision: number | null }>("SELECT MAX(revision) AS revision FROM transfers").get()?.revision ?? 0;
}

export function teamRevision() {
  return ledger(false, latestRevision) ?? 0;
}

function promotion(db: Database.Database) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='chief_promotion'").get()) return;
  return db.prepare<[], Promotion & { requestHash: string }>(
    "SELECT firstChief,secondChief,revision,promotedAt,requestHash FROM chief_promotion").get();
}

function receipt({ firstChief, secondChief, revision, promotedAt }: Promotion) {
  return { principalId: original, firstChief, secondChief, revision, promotedAt };
}

export function chiefPromotion() {
  const saved = ledger(false, promotion);
  return saved && receipt(saved);
}

export function teamTransfers(workerId: string) {
  return ledger(false, db => db.prepare<[string], {
    managerId: string; revision: number; transferredAt: number; previousManagerId: string | null;
  }>(`SELECT t.managerId,t.revision,t.transferredAt,
        CASE WHEN t.revision>c.revision AND t.previousRevision=c.revision AND p.workerId<>t.workerId
          THEN c.firstChief ELSE p.managerId END AS previousManagerId
      FROM transfers t CROSS JOIN chief_promotion c
      LEFT JOIN transfers p ON p.revision=t.previousRevision WHERE t.workerId=? ORDER BY t.revision`).all(workerId));
}

export function transferredSource(delegationId: string) {
  return ledger(false, db => db.prepare<[string], { workerId: string; messageId: string }>(
    "SELECT workerId,messageId FROM handovers WHERE delegationId=? AND notified=1").get(delegationId));
}

export function historicalChiefs() {
  return ledger(false, db => db.prepare<[], { managerId: string }>(
    "SELECT DISTINCT managerId FROM transfers ORDER BY managerId").all().map(row => row.managerId)) ?? [];
}

function recordTransfer(db: Database.Database, current: Responsibility, managerId: string, now: number) {
  return db.prepare<[string, string, number, number], Responsibility>(`INSERT INTO transfers
    (workerId,managerId,previousRevision,transferredAt) VALUES (?,?,?,?) RETURNING workerId,managerId,revision`)
    .get(current.workerId, managerId, current.revision, now)!;
}

function chiefAllowance(id: string) {
  requireDispatch(id, "manageTeams");
  return readAgentSnapshot(id, (db, config) => {
    const monetary = approvedModelSpending(config).monetary;
    if (!config.unattended || !monetary?.automatic || config.businessAssignment) {
      throw new MandateError("Each Chief needs an independent approved request limit.", 403);
    }
    if (monetary.provider === "openai") {
      requireMandate("openAi");
      checkMonthlySpendingReservation(db, monetary.budget);
      return monetary.budget.maxRequestNanos;
    }
    const { maxRequestNanos } = config.unattended;
    checkSpendingReservation(db, { ...config, maxRequestNanos });
    return maxRequestNanos;
  });
}

function validTeam(team: unknown): team is Team {
  return !!team && typeof team === "object" && Object.keys(team).length === 2 &&
    "managerId" in team && typeof team.managerId === "string" && isAgentId(team.managerId) &&
    "workers" in team && Array.isArray(team.workers) && team.workers.every(id => typeof id === "string" && isAgentId(id));
}

export function promoteChief(input: unknown) {
  requireExecutionHost();
  if (!input || typeof input !== "object" || Object.keys(input).length !== 3 ||
      !("expectedRevision" in input) || typeof input.expectedRevision !== "number" || !Number.isSafeInteger(input.expectedRevision) ||
      !("first" in input) || !validTeam(input.first) || !("second" in input) || !validTeam(input.second)) {
    throw new MandateError("Provide the Team revision and two complete Team assignments.");
  }
  const { expectedRevision, first, second } = input;
  const teams = [first, second].map(({ managerId, workers }) => ({ managerId, workers: [...workers].sort() }));
  const requestHash = createHash("sha256").update(JSON.stringify([expectedRevision, teams])).digest("hex");
  return ledger(true, db => {
    const prior = promotion(db);
    if (prior) {
      if (prior.requestHash !== requestHash) throw new Error("The original Chief has already been promoted.");
      return receipt(prior);
    }
    requireChiefDispatch("manageTeams");
    if (!activeMandate()) throw new MandateError("Confirm an operating mandate before forming Teams.", 403);
    if (latestRevision(db) !== expectedRevision) throw new Error("Worker responsibility changed. Reload the Team.");
    if (first.managerId === second.managerId || teams.some(team => team.managerId === original || !isChief(team.managerId))) {
      throw new Error("Select two distinct Team Chiefs.");
    }
    const remaining = new Set(agentIds().filter(id => !isChief(id)));
    const allowance = chiefAllowance(original) + chiefAllowance(first.managerId) + chiefAllowance(second.managerId);
    withUsdReservation(businessSalesStatus, check => check(allowance));
    const promotedAt = Date.now();
    for (const { managerId, workers } of teams) {
      if (!workers.length) throw new Error("Each Team needs a Worker.");
      for (const workerId of workers) {
        if (!remaining.delete(workerId)) throw new Error("Assign each current Worker exactly once.");
        requireDispatch(workerId, "manageTeams");
        const explicit = latest(db, workerId);
        const current = explicit ?? initialResponsibility(workerId, db);
        if (current.managerId !== managerId) {
          recordTransfer(db, current, managerId, promotedAt);
        } else if (!explicit) {
          db.prepare("INSERT INTO retained_workers VALUES (?)").run(workerId);
        }
      }
    }
    if (remaining.size) throw new Error("Assign each current Worker exactly once.");
    const revision = latestRevision(db);
    db.prepare("INSERT INTO chief_promotion VALUES (1,?,?,?,?,?)")
      .run(requestHash, first.managerId, second.managerId, revision, promotedAt);
    return receipt({ firstChief: first.managerId, secondChief: second.managerId, revision, promotedAt });
  });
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
  return current;
}

export function withTeamLock<T>(action: (teams: Database.Database) => T) {
  return ledger(true, action);
}

export function tryTeamClaim<T>(claim: () => T): T | "busy" {
  let entered = false;
  try {
    return withTeamLock(() => {
      entered = true;
      return claim();
    });
  } catch (error) {
    if (!entered && error instanceof Database.SqliteError && error.code === "SQLITE_BUSY") return "busy";
    throw error;
  }
}

export function handoverManagers(teams: Database.Database, workerId: string) {
  return teams.prepare<[string], { managerId: string }>(
    "SELECT DISTINCT managerId FROM transfers WHERE workerId=?").all(workerId);
}

export function transferredQueueRevision(workerId: string, jobId: string, delegationId: string) {
  return ledger(false, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='handovers'").get()) return;
    return db.prepare(`SELECT queuedRevision FROM handovers
      WHERE workerId=? AND messageId=? AND delegationId=? AND notified=0`)
      .pluck().get(workerId, conversationMessageId(jobId), delegationId);
  });
}

export function supervisedMessages(managerId: string, workerId: string) {
  const current = workerResponsibility(workerId);
  if (managerId !== current.managerId) throw new Error("Only the responsible Chief may inspect this Worker.");
  if (!current.revision) return;
  const commitments = ledger(false, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='handovers'").get()) return [];
    return db.prepare<[string, number], { delegationId: string; messageId: string }>(
      "SELECT delegationId,messageId FROM handovers WHERE workerId=? AND revision=?").all(workerId, current.revision);
  });
  const transferred = new Map(commitments?.map(row => [row.messageId, row.delegationId]));
  return (revision: unknown, message: unknown, delegation: unknown) => Number(
    typeof revision === "number" && revision >= current.revision ||
    typeof message === "string" && typeof delegation === "string" && transferred.get(message) === delegation);
}

export const teamTopics = ["review_public_checklist", "check_capacity", "review_public_offer"] as const;
type HelpRequest = { id: string; requester: string; topic: typeof teamTopics[number] } &
  ({ workerId: string } | { managerId: string });

export function requestTeamHelp(request: HelpRequest, beforeEffect: () => void) {
  requireExecutionHost();
  return ledger(true, db => {
    const { id, requester, topic } = request;
    if (!teamTopics.includes(topic) || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) {
      throw new Error("Choose a public Team topic.");
    }
    const split = promotion(db);
    const workerId = "workerId" in request ? request.workerId : "";
    let route: Pick<Responsibility, "managerId" | "revision">;
    if ("managerId" in request) {
      if (!split || requester !== original || ![split.firstChief, split.secondChief].includes(request.managerId) ||
          !isChief(request.managerId)) throw new Error("Choose a current Team Chief.");
      route = { managerId: request.managerId, revision: split.revision };
    } else {
      if (split && requester === original) throw new Error("The Principal directs Chiefs, not Workers.");
      route = responsibility(db, workerId);
    }
    const { managerId, revision } = route;
    if (!isChief(requester) || requester === managerId) throw new Error("Choose a Worker from another Team.");
    const prior = db.prepare<[string], Responsibility & HelpRequest>("SELECT * FROM team_topics WHERE id=?").get(id);
    if (prior && (prior.managerId !== managerId || prior.revision !== revision || prior.workerId !== workerId || prior.requester !== requester || prior.topic !== topic)) {
      throw new Error("Worker responsibility changed. Review the original request.");
    }
    if (!prior) {
      requireDispatch(requester, "manageTeams");
      requireDispatch(managerId, "manageTeams");
      beforeEffect();
      db.prepare("INSERT INTO team_topics (id,requester,managerId,workerId,revision,topic) VALUES (?,?,?,?,?,?)")
        .run(id, requester, managerId, workerId, revision, topic);
    }
    return { id, managerId, state: "requested" };
  });
}

export function recentTeamRequests(managerId: string) {
  return ledger(false, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='team_topics'").get()) return [];
    return db.prepare<[string], { id: string; requester: string; workerId: string | null; topic: HelpRequest["topic"] }>(`
    SELECT id,requester,NULLIF(workerId,'') AS workerId,topic FROM team_topics h WHERE managerId=?
    AND NOT EXISTS (SELECT 1 FROM transfers WHERE workerId=h.workerId AND revision>h.revision)
    ORDER BY rowid DESC LIMIT 10`).all(managerId).filter(row => teamTopics.includes(row.topic));
  }) ?? [];
}

export function transferWorker({ expected, managerId }: { expected: Responsibility; managerId: string }) {
  requireExecutionHost();
  const { workerId } = expected;
  return ledger(true, db => {
    const current = responsibility(db, workerId);
    if (workerWorkStopped(workerId)) throw new Error("Resolve the Worker Retirement case before transferring responsibility.");
    const split = promotion(db);
    if (managerId === original && split) throw new Error("The Principal directs Chiefs, not Workers.");
    if (current.revision !== expected.revision || current.managerId !== expected.managerId ||
        current.promotionRevision !== expected.promotionRevision) {
      if (current.managerId === managerId && db.prepare("SELECT 1 FROM transfers WHERE workerId=? AND revision=? AND previousRevision=?")
        .get(workerId, current.revision, expected.revision)) return current;
      throw new Error("Worker responsibility changed. Reload the Team.");
    }
    if (!isChief(managerId)) throw new Error("Select a managing Chief.");
    loadAgent(agentDirectory(managerId));
    if (current.managerId === managerId) return current;
    requireDispatch(current.managerId, "manageTeams");
    requireDispatch(managerId, "manageTeams");
    requireDispatch(workerId, "manageTeams");
    if (split) {
      if (![split.firstChief, split.secondChief].includes(managerId)) throw new Error("Choose a current Team Chief.");
      return recordTransfer(db, current, managerId, Date.now());
    }
    if (agentIds().some(id => id !== workerId && !isChief(id) && responsibility(db, id).managerId !== managerId)) {
      throw new Error("A second Team requires promotion of the original Chief.");
    }
    const moved = recordTransfer(db, current, managerId, Date.now());
    if (initialResponsibility(workerId, db).managerId !== managerId) {
      db.prepare("INSERT OR REPLACE INTO sole_manager VALUES (1,?,?)").run(managerId, moved.revision);
    }
    return moved;
  });
}
