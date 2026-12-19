import type Database from "better-sqlite3";
import { commercialEnabled, commercialMandate, operationStore } from "./commercial-mandate.js";
import { readFinanceDatabase } from "../manual-finance.js";
import { salesSearchStatus } from "../sales.js";
import { mailStatus } from "../sales-mail.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { approvedServiceIds } from "./service-mandate.js";

const day = 86_400_000;
export const commercialTargets = [[7,1_000_000],[30,20_000_000],[90,100_000_000],[180,300_000_000],[365,600_000_000]] as const;

// The existing operation launch controls Owner payout history. This separate
// record establishes when the portfolio first had permission and capability
// to take real orders. Reading a page never creates it.
function readReadiness() {
  if (!commercialEnabled()) return false;
  const seller = readFinanceDatabase(db => ({
    identity: db.prepare("SELECT 1 FROM business_identity WHERE id=1").get(),
    receiving: db.prepare("SELECT 1 FROM bank_details WHERE id=1").get(),
  }));
  if (!seller?.identity || !seller.receiving) return false;
  const search = salesSearchStatus();
  const test = search.demandTest;
  if (!test || test.blocker || test.automatic) return false;
  const business = businessSalesStatus();
  if (!(business.connected ? business.mailboxActive : mailStatus().connected)) return false;
  // A service test requires a selected deliverable. The default audit has
  // an existing deterministic delivery and settlement workflow.
  if (test.serviceId && (test.serviceId !== "service-template" || !approvedServiceIds().length)) return false;
  if ((test.channel === "partners" || test.channel === "buyer-requests") &&
      !(search.configured && search.enabled)) return false;
  return ["introductions","partners","buyer-requests","inbound"].includes(test.channel);
}

function readiness() {
  try { return readReadiness(); }
  catch { return false; }
}

function clockRow(db: Database.Database) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='commercial_launch'").get()) return null;
  return db.prepare<[],{at:number}>("SELECT at FROM commercial_launch WHERE id=1").get()?.at ?? null;
}

/** Called only from an authorised start or the running scheduler. */
export function startCommercialClockIfReady(now = Date.now()) {
  const mandate = commercialMandate();
  if (!Number.isSafeInteger(now) || now < 0 || !mandate || now < mandate.launch) return;
  if (operationStore(false,clockRow) !== null || !readiness()) return;
  operationStore(true, db => db.transaction(() => {
    if (clockRow(db) !== null || !readiness()) return;
    db.exec(`CREATE TABLE IF NOT EXISTS commercial_launch (
      id INTEGER PRIMARY KEY CHECK(id=1), at INTEGER NOT NULL, revision INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS commercial_launch_no_update BEFORE UPDATE ON commercial_launch
        BEGIN SELECT RAISE(ABORT,'Commercial launch is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS commercial_launch_no_delete BEFORE DELETE ON commercial_launch
        BEGIN SELECT RAISE(ABORT,'Commercial launch is immutable'); END;`);
    db.prepare("INSERT INTO commercial_launch(id,at,revision) VALUES(1,?,?)").run(now,mandate.revision);
  }).immediate());
}

/** Read-only projection. Deadlines use continuous UTC hours, including DST. */
export function commercialLaunchClock(now = Date.now()) {
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid clock time.");
  const launch = commercialMandate() ? operationStore(false, clockRow) : null;
  return { launch, milestones: commercialTargets.map(([days,targetCents]) => {
    const deadline = launch === null ? null : launch + days * day;
    return {days,targetCents,deadline,state:deadline === null ? "setup" :
      now < deadline ? "upcoming" : now === deadline ? "due" : "elapsed"};
  }) };
}
