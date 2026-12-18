import type Database from "better-sqlite3";
import { agentIds } from "../fleet-paths.js";
import { isChief, teamDirectory, workerResponsibility } from "../team-ownership.js";
import { workerRetired } from "../worker-retirement-state.js";
import { activeMandate, requireMandate } from "../operating-mandate.js";

type Strategy = { constraint: string; evidence: string[]; stopRule: string };
type Facts = {
  strategy: Strategy;
  contributionCents: number;
  growthAvailableCents: number;
  unresolvedObligations: number;
  recentPaidBuyers: number;
};
type Allocation = {
  offer: string; chiefId: string; workers: string; plan: string; allocatedAt: number;
  closedAt: number | null; closureReason: string | null;
};
type Disposition = { workerId: string; decision: "retain" | "reassigned" | "retired"; evidence: string };

function schema(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS business_team_allocations (
    offer TEXT PRIMARY KEY, chiefId TEXT NOT NULL UNIQUE, workers TEXT NOT NULL, plan TEXT NOT NULL,
    allocatedAt INTEGER NOT NULL, closedAt INTEGER, closureReason TEXT
  );
  CREATE TABLE IF NOT EXISTS business_worker_dispositions (
    offer TEXT NOT NULL, workerId TEXT NOT NULL, decision TEXT NOT NULL, evidence TEXT NOT NULL,
    PRIMARY KEY(offer,workerId)
  );
  CREATE TABLE IF NOT EXISTS business_allocation_events (
    id INTEGER PRIMARY KEY, offer TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL
  )`);
}

function event(db: Database.Database, offer: string, action: string, detail: unknown) {
  db.prepare("INSERT INTO business_allocation_events (offer,action,detail,at) VALUES (?,?,?,?)")
    .run(offer, action, JSON.stringify(detail), Date.now());
}

function allocations(db: Database.Database): Allocation[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='business_team_allocations'").get()) return [];
  return db.prepare<[], Allocation>("SELECT * FROM business_team_allocations ORDER BY allocatedAt,offer").all();
}

function dispositions(db: Database.Database, offer: string): Disposition[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='business_worker_dispositions'").get()) return [];
  return db.prepare<[string], Disposition>("SELECT workerId,decision,evidence FROM business_worker_dispositions WHERE offer=? ORDER BY workerId").all(offer);
}

function workersFor(chiefId: string) {
  return agentIds({ missing: "error" }).filter(id => !isChief(id) && !workerRetired(id) &&
    workerResponsibility(id).managerId === chiefId);
}

function reason(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) {
    throw new Error("Record the supporting evidence and closure criteria.");
  }
  return value.trim();
}

function amount(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("Record a nonnegative incremental cost in AUD cents.");
  }
  return value;
}

export function businessAllocationReview(db: Database.Database, facts: Facts) {
  const records = allocations(db).map(row => ({
    ...row, workers: JSON.parse(row.workers) as string[],
    plan: JSON.parse(row.plan) as {
      incrementalCents: number; existingCapacity: string; dedicatedTeam: string;
      demand: string; management: string; closureCriteria: string;
    },
    dispositions: dispositions(db, row.offer),
  }));
  const blockers: string[] = [];
  if (facts.strategy.constraint !== "capacity") blockers.push("Verified repeat demand and reconciled profitable work are required.");
  if (facts.recentPaidBuyers < 2) blockers.push("Recent paid and accepted demand from independent buyers is required.");
  if (facts.growthAvailableCents <= 0) blockers.push("No confirmed growth funds are available.");
  if (records.some(row => row.closedAt === null)) blockers.push("An existing dedicated allocation is already active for this offer.");
  return {
    eligible: blockers.length === 0, blockers, offer: "supplier-audit",
    offerOwner: "fleet", evidence: facts.strategy.evidence,
    availableCents: facts.growthAvailableCents, contributionCents: facts.contributionCents, recentPaidBuyers: facts.recentPaidBuyers,
    alternatives: ["Reuse existing capacity", "Allocate a dedicated Chief and exclusive Team"],
    unresolvedObligations: facts.unresolvedObligations, records,
    events: db.prepare("SELECT 1 FROM sqlite_master WHERE name='business_allocation_events'").get()
      ? db.prepare<[], { offer: string; action: string; detail: string; at: number }>(
        "SELECT offer,action,detail,at FROM business_allocation_events ORDER BY id DESC LIMIT 50").all()
        .map(row => ({ ...row, detail: JSON.parse(row.detail) as unknown }))
      : [],
    spendingAuthority: "Allocation records a Team assignment. Each expense still requires its existing funding and approval checks.",
    closureRule: "Settle customer and financial obligations first. Review each Worker separately.",
  };
}

export function changeBusinessAllocation(db: Database.Database, facts: Facts, input: Record<string, unknown>) {
  if (!db.inTransaction) throw new Error("Review Business allocation inside the finance transaction.");
  if (!activeMandate()) throw new Error("Confirm an operating mandate before managing Businesses.");
  requireMandate("manageTeams");
  schema(db);
  const offer = "supplier-audit";
  const current = allocations(db).find(row => row.offer === offer && row.closedAt === null);
  if (input.action === "allocate-business") {
    const review = businessAllocationReview(db, facts);
    if (!review.eligible) throw new Error("Dedicated allocation requires eligible funded demand and available growth funds.");
    const chiefId = input.chiefId;
    if (typeof chiefId !== "string" || !teamDirectory().promoted || !teamDirectory().teamChiefs.includes(chiefId) ||
        chiefId === "chief-of-staff" || !isChief(chiefId)) {
      throw new Error("Select an existing dedicated Team Chief after exclusive Team promotion.");
    }
    const workers = workersFor(chiefId);
    if (!workers.length) throw new Error("The dedicated Chief needs an exclusively assigned Worker.");
    const plan = {
      incrementalCents: amount(input.incrementalCents),
      existingCapacity: reason(input.existingCapacity),
      dedicatedTeam: reason(input.dedicatedTeam),
      demand: reason(input.demand),
      management: reason(input.management),
      closureCriteria: reason(input.closureCriteria),
    };
    if (plan.incrementalCents > facts.growthAvailableCents || plan.incrementalCents >= facts.contributionCents) {
      throw new Error("Incremental cost must fit available growth funds and leave positive verified contribution.");
    }
    db.prepare("INSERT INTO business_team_allocations VALUES (?,?,?,?,?,NULL,NULL) ON CONFLICT(offer) DO UPDATE SET chiefId=excluded.chiefId, workers=excluded.workers, plan=excluded.plan, allocatedAt=excluded.allocatedAt, closedAt=NULL, closureReason=NULL")
      .run(offer, chiefId, JSON.stringify(workers), JSON.stringify(plan), Date.now());
    db.prepare("DELETE FROM business_worker_dispositions WHERE offer=?").run(offer);
    event(db, offer, "allocated", { chiefId, workers, plan, evidence: facts.strategy.evidence });
    return;
  }
  if (!current) throw new Error("No active dedicated Business allocation.");
  const originalWorkers = JSON.parse(current.workers) as string[];
  const relevant = new Set([...originalWorkers, ...workersFor(current.chiefId)]);
  if (input.action === "business-worker-disposition") {
    const workerId = input.workerId;
    if (typeof workerId !== "string" || !relevant.has(workerId)) throw new Error("Select a Worker from this Team.");
    const decision = input.decision;
    if (decision !== "retain" && decision !== "reassigned" && decision !== "retired") throw new Error("Review each Worker separately.");
    const retired = workerRetired(workerId);
    const manager = workerResponsibility(workerId).managerId;
    if (decision === "retired" ? !retired : retired || (decision === "reassigned" ? manager === current.chiefId : manager !== current.chiefId)) {
      throw new Error("Complete the separate Worker responsibility or retirement decision first.");
    }
    const evidence = reason(input.evidence);
    db.prepare("INSERT OR REPLACE INTO business_worker_dispositions VALUES (?,?,?,?)")
      .run(offer, workerId, decision, evidence);
    event(db, offer, "worker-reviewed", { workerId, decision, evidence });
    return;
  }
  if (input.action === "close-business") {
    if (facts.unresolvedObligations || !facts.strategy.evidence.length) {
      throw new Error("Settle customer and financial obligations before closing the Business.");
    }
    const decisions = new Map(dispositions(db, offer).map(row => [row.workerId, row.decision]));
    for (const worker of relevant) {
      const decision = decisions.get(worker);
      const retired = workerRetired(worker);
      const manager = workerResponsibility(worker).managerId;
      if (!decision || (decision === "retired" ? !retired : retired ||
          (decision === "reassigned" ? manager === current.chiefId : manager !== current.chiefId))) {
        throw new Error("Review each Worker separately before closing the Business.");
      }
    }
    const closureReason = reason(input.reason);
    db.prepare("UPDATE business_team_allocations SET closedAt=?,closureReason=? WHERE offer=?")
      .run(Date.now(), closureReason, offer);
    event(db, offer, "closed", { chiefId: current.chiefId, closureReason });
    return;
  }
  throw new Error("Choose a valid Business allocation action.");
}
