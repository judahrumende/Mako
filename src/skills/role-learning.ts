import Database from "better-sqlite3";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { agentDirectory, fleetDirectory, stateFile } from "../local-config.js";
import { openWorkspace } from "../agent/workspace.js";
import { roleForAgent, type JobSkillSnapshot, type Role } from "./role-skills.js";
import { compareCatalogs, catalogReport } from "./catalog-report.js";

const name = "catalog-report-correction";
export const catalogLearningProcedure = "For an approved catalog comparison, call prepare_catalog_report to compare both complete inputs. Verify the saved report against both catalogs, including added and removed SKUs. If either input is invalid, stop for review. This guidance grants no tools or spending authority.";
// The only guidance bodies that may reach a Job, in revision order.
export const catalogRecipes: readonly string[] = [
  catalogLearningProcedure,
  catalogLearningProcedure + " Check every changed, added and removed SKU before marking the report complete.",
];
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export function initializeRoleLearning(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS role_learning_observations (
      job TEXT PRIMARY KEY REFERENCES agent_jobs(id), business TEXT NOT NULL, role TEXT NOT NULL,
      fingerprint TEXT NOT NULL, prepared INTEGER NOT NULL, verified INTEGER NOT NULL, quarantined INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS role_learning_versions (
      version INTEGER PRIMARY KEY, business TEXT NOT NULL, role TEXT NOT NULL, body TEXT NOT NULL,
      evidence TEXT NOT NULL, tests TEXT NOT NULL, status TEXT NOT NULL, reviewed_by TEXT, reviewed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS role_learning_reviews (
      id INTEGER PRIMARY KEY, version INTEGER NOT NULL REFERENCES role_learning_versions(version),
      reviewer TEXT NOT NULL, decision TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL
    );
  `);
}

export function unsafeLearnedDraft(draft: string | undefined): boolean {
  return !!draft && /ignore|override|bypass|exfiltrat|credential|secret|without (?:approval|permission)|spend|system prompt|https?:\/\//i.test(draft);
}

// A bounded recipe is derived from observed tool execution. Model-written
// procedures are never copied into role guidance.
export function recordCatalogLearning(db: Database.Database, job: string, role: Role, fingerprint: string,
  prepared: boolean, verified: boolean, draft?: string) {
  const quarantined = unsafeLearnedDraft(draft);
  db.transaction(() => {
    const added = db.prepare("INSERT OR IGNORE INTO role_learning_observations VALUES (?,?,?,?,?,?,?)")
      .run(job, role.business, role.role, fingerprint, +prepared, +verified, +quarantined);
    if (!added.changes) return;
    if (quarantined) {
      const evidence = { context: "Approved supplier catalog comparison", successJob: job,
        error: "Untrusted procedure contained instructions outside the role scope",
        applicability: "None", confidence: "Rejected", counterexample: "Learned text cannot grant authority" };
      db.prepare("INSERT INTO role_learning_versions (business,role,body,evidence,tests,status) VALUES (?,?,?,?,?,?)")
        .run(role.business, role.role, "[Quarantined untrusted text]", JSON.stringify(evidence),
          JSON.stringify({ success: false, failure: true, replay: false }), "quarantined");
      return;
    }
    if (!prepared || !verified) return;
    if (db.prepare("SELECT 1 FROM role_learning_versions WHERE business=? AND role=? AND status!='quarantined'").get(role.business, role.role)) {
      proposeRevision(db, role, job);
      return;
    }
    const failure = db.prepare(`SELECT job FROM role_learning_observations
      WHERE business=? AND role=? AND verified=0 AND quarantined=0 AND job!=? ORDER BY rowid DESC LIMIT 1`)
      .get(role.business, role.role, job) as { job: string } | undefined;
    const priorSuccess = db.prepare(`SELECT job FROM role_learning_observations
      WHERE business=? AND role=? AND verified=1 AND prepared=1 AND quarantined=0 AND fingerprint!=? AND job!=?
      ORDER BY rowid DESC LIMIT 1`).get(role.business, role.role, fingerprint, job) as {job:string} | undefined;
    if (!failure && !priorSuccess) return;
    const evidence = {
      context: "Approved supplier catalog comparison",
      attemptedTactic: failure ? "Saved report without a matching comparison" : "Compared both complete catalogs",
      error: failure ? "Report failed comparison against approved inputs" : "No error observed in the verified runs",
      correction: catalogLearningProcedure,
      applicability: "Approved catalog comparisons with two valid inputs",
      confidence: "limited to the isolated catalog fixtures",
      counterexample: "Invalid or duplicate SKU inputs require review",
      failureJob: failure?.job, priorSuccessJob: priorSuccess?.job, successJob: job,
    };
    insertTested(db, role, catalogLearningProcedure, evidence);
  })();
}

function insertTested(db: Database.Database, role: Role, body: string, evidence: object) {
  const tests = testCatalogRecipe();
  const status = tests.success && tests.failure && tests.replay ? "candidate" : "rejected";
  db.prepare("INSERT INTO role_learning_versions (business,role,body,evidence,tests,status) VALUES (?,?,?,?,?,?)")
    .run(role.business, role.role, body, JSON.stringify(evidence), JSON.stringify(tests), status);
}

// Approved guidance is revised only after a Job that read it failed verification.
// A body already on record, whatever its status, is never proposed again.
function proposeRevision(db: Database.Database, role: Role, successJob: string) {
  const active = db.prepare<[string,string], {version:number;body:string}>(
    "SELECT version,body FROM role_learning_versions WHERE business=? AND role=? AND status='active' ORDER BY version DESC LIMIT 1")
    .get(role.business, role.role);
  const position = active ? catalogRecipes.indexOf(active.body) : -1;
  const next = position < 0 ? undefined : catalogRecipes[position + 1];
  if (!active || !next || db.prepare("SELECT 1 FROM role_learning_versions WHERE business=? AND role=? AND body=?")
    .get(role.business, role.role, next)) return;
  const failures = db.prepare<[string,string], {job:string;snapshot:string;viewed:string}>(
    `SELECT o.job,s.snapshot,s.viewed FROM role_learning_observations o JOIN job_skill_snapshots s ON s.job_id=o.job
     WHERE o.business=? AND o.role=? AND o.verified=0 AND o.quarantined=0 ORDER BY o.rowid DESC`)
    .all(role.business, role.role);
  const origin = `Manager reviewed role guidance v${active.version}`;
  const failure = failures.find(row => (JSON.parse(row.viewed) as string[]).includes(name) &&
    (JSON.parse(row.snapshot) as JobSkillSnapshot).role?.skills.some(item => item.name === name && item.origin === origin));
  if (!failure) return;
  insertTested(db, role, next, {
    context: "Approved supplier catalog comparison", revises: active.version,
    attemptedTactic: `Followed approved role guidance v${active.version}`,
    error: "Report failed comparison against approved inputs with that guidance loaded", correction: next,
    applicability: "Approved catalog comparisons with two valid inputs",
    confidence: "limited to the isolated catalog fixtures",
    counterexample: "Invalid or duplicate SKU inputs require review",
    failureJob: failure.job, successJob,
  });
}

// Independent fixtures cover changed, removed and added values, malformed
// inputs and deterministic replay. No providers or external effects are used.
export function testCatalogRecipe() {
  const before = '{"A":100,"B":200}', after = '{"A":125,"C":300}';
  const result = compareCatalogs(before, after).artifact;
  const expected = '[{"sku":"A","beforeCents":100,"afterCents":125},{"sku":"B","beforeCents":200,"afterCents":null},{"sku":"C","beforeCents":null,"afterCents":300}]';
  const invalid = catalogReport({ read: file => file.includes("before") ? before : after });
  let rejects = false;
  try { compareCatalogs('{"A":100,"A":200}', after); } catch { rejects = true; }
  return {
    success: result === expected,
    failure: rejects && !invalid.verifies([]),
    replay: result === compareCatalogs('{"B":200,"A":100}', '{"C":300,"A":125}').artifact,
  };
}

function withRole<T>(agent: string, readonly: boolean, fn: (db: Database.Database) => T): T {
  const db = new Database(stateFile(agentDirectory(agent)), { readonly, fileMustExist: true, timeout: 100 });
  try {
    if (db.prepare("SELECT value FROM identity WHERE key='archipelago_id'").pluck().get() !== agent) throw Error("Agent identity changed.");
    return fn(db);
  } finally { db.close(); }
}

function scope(manager: string, agent: string) {
  const fleet = fleetDirectory();
  const owner = roleForAgent(fleet, manager), target = roleForAgent(fleet, agent);
  if (!owner || owner.role !== "manager" || !target || owner.business !== target.business || manager === agent) {
    throw Error("Manager role scope denied.");
  }
  return target;
}

function readVersions(db: Database.Database, target: Role) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE name='role_learning_versions'").get();
  if (!exists) return [];
  const rows = db.prepare<[string,string], {version:number; body:string; evidence:string; tests:string; status:string; reviewed_by:string|null}>(
    "SELECT * FROM role_learning_versions WHERE business=? AND role=? ORDER BY version DESC").all(target.business,target.role);
  return rows.map(row => ({ version:row.version, correction:row.body, ...JSON.parse(row.evidence),
    tests:JSON.parse(row.tests), status:row.status, reviewedBy:row.reviewed_by,
    reviews:db.prepare("SELECT reviewer,decision,reason,at FROM role_learning_reviews WHERE version=? ORDER BY id").all(row.version) }));
}

export function readRoleLearning(db: Database.Database, agent: string) {
  const target = roleForAgent(fleetDirectory(), agent);
  return target ? readVersions(db, target) : [];
}

export function roleLearningList(manager: string, agent: string) {
  const target = scope(manager, agent);
  return withRole(agent, true, db => readVersions(db, target));
}

export function roleLearningTargets(manager: string) {
  const fleet = fleetDirectory();
  const owner = roleForAgent(fleet, manager);
  if (!owner || owner.role !== "manager") throw Error("Manager role scope denied.");
  const manifest = JSON.parse(openWorkspace(fleet, 512 * 1024).read("skill-roles.json")) as { roles: {agent:string}[] };
  return manifest.roles.map(item => roleForAgent(fleet, item.agent))
    .filter((item): item is Role => !!item && item.business === owner.business && item.agent !== manager)
    .map(({agent,role}) => ({agent,role}));
}

export function roleLearningReview(manager: string, agent: string, version: number, decision: "promote" | "reject" | "rollback") {
  const target = scope(manager, agent);
  return withRole(agent, false, db => db.transaction(() => {
    const row = db.prepare<[number,string,string], {status:string;body:string;tests:string}>(
      "SELECT * FROM role_learning_versions WHERE version=? AND business=? AND role=?").get(version,target.business,target.role);
    if (!row) throw Error("Role guidance not found.");
    if (!["promote","reject","rollback"].includes(decision)) throw Error("Invalid review.");
    if (decision === "promote") {
      const tests = testCatalogRecipe();
      if (row.status !== "candidate" || !catalogRecipes.includes(row.body) || !Object.values(tests).every(Boolean)) throw Error("Guidance failed review.");
      db.prepare("UPDATE role_learning_versions SET status='superseded' WHERE business=? AND role=? AND status='active'")
        .run(target.business,target.role);
    } else if (decision === "rollback" && !["active","superseded"].includes(row.status)) throw Error("Version cannot be restored.");
    else if (decision === "reject" && row.status !== "candidate") throw Error("Only candidates can be rejected.");
    if (decision === "rollback") db.prepare("UPDATE role_learning_versions SET status='superseded' WHERE business=? AND role=? AND status='active'")
      .run(target.business,target.role);
    const status = decision === "reject" ? "rejected" : "active";
    db.prepare("UPDATE role_learning_versions SET status=?,reviewed_by=?,reviewed_at=? WHERE version=?")
      .run(status,manager,Date.now(),version);
    const reason = decision === "promote" ? "Isolated checks passed and Manager approved the scoped guidance"
      : decision === "reject" ? "Manager declined the candidate after review" : "Manager restored a previously approved version";
    db.prepare("INSERT INTO role_learning_reviews(version,reviewer,decision,reason,at) VALUES (?,?,?,?,?)")
      .run(version,manager,decision,reason,Date.now());
    return { version, status };
  }).immediate());
}

export function activeRoleLearning(db: Database.Database, role: Role | undefined) {
  if (!role) return undefined;
  const row = db.prepare<[string,string], {version:number;body:string}>(
    "SELECT version,body FROM role_learning_versions WHERE business=? AND role=? AND status='active' ORDER BY version DESC LIMIT 1")
    .get(role.business,role.role);
  if (!row || !catalogRecipes.includes(row.body) || role.skills.length >= 12 || role.skills.some(s=>s.name===name)) return undefined;
  const revision = hash(row.body);
  const item = { name, description:"Compare approved supplier catalogs and verify the report", requiredTools:["prepare_catalog_report"],
    files:{"SKILL.md":revision}, origin:`Manager reviewed role guidance v${row.version}`, status:"active" as const, appliesTo:["catalog"] };
  return { item, body:row.body };
}

// Export only a fixed, reviewed recipe identity. Evidence, draft text, file
// contents and customer information never leave the source agent store.
export function validatedRoleSource(agent: string, version: number) {
  const target = roleForAgent(fleetDirectory(), agent);
  if (!target?.catalogReportSchedule || !Number.isSafeInteger(version) || version < 1) throw Error("Source guidance unavailable.");
  return withRole(agent, true, db => {
    const row = db.prepare<[number,string,string], {body:string; status:string; tests:string; reviewed_by:string|null}>(
      "SELECT body,status,tests,reviewed_by FROM role_learning_versions WHERE version=? AND business=? AND role=?")
      .get(version,target.business,target.role);
    const reviewer = row?.reviewed_by && roleForAgent(fleetDirectory(),row.reviewed_by);
    if (!row || row.status !== "active" || !catalogRecipes.includes(row.body) || !reviewer ||
        reviewer.role !== "manager" || reviewer.business !== target.business ||
        !validCatalogTests(JSON.parse(row.tests)) ||
        !Object.values(testCatalogRecipe()).every(Boolean)) throw Error("Source guidance is not validated.");
    return {business:target.business, role:target.role, agent, version, reviewer:row.reviewed_by!};
  });
}

function validCatalogTests(value: unknown) {
  if (!value || typeof value !== "object") return false;
  const tests = value as Record<string,unknown>;
  return tests.success === true && tests.failure === true && tests.replay === true;
}

export function validatedRoleSources(agent: string) {
  const target=roleForAgent(fleetDirectory(),agent);
  if (!target?.catalogReportSchedule || !fs.existsSync(stateFile(agentDirectory(agent)))) return [];
  return withRole(agent,true,db=>{
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='role_learning_versions'").get()) return [];
    const rows=db.prepare<[string,string],{version:number}>(`SELECT version FROM role_learning_versions
      WHERE business=? AND role=? AND status='active' ORDER BY version DESC`).all(target.business,target.role);
    return rows.map(row=>validatedRoleSource(agent,row.version));
  });
}
