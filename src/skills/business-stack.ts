import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { operationStore } from "../commerce/commercial-store.js";
import { fleetDirectory } from "../fleet-paths.js";
import type { Role } from "./role-skills.js";
import bundled from "./business-stack-data.json" with { type: "json" };

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const bundleDigest = "50d190993140dd3cf0049254a6565dddc8184531ee9ca20f6450b2ebadbde199";
type Entry = (typeof bundled.roles)[keyof typeof bundled.roles];
const roles: Record<string, Entry> = bundled.roles;
const id = /^[a-z][a-z0-9-]{0,63}$/;

function entry(role: string, revision?: string): Entry {
  if (hash(JSON.stringify(bundled) + "\n") !== bundleDigest) throw Error("Business Stack package failed verification.");
  const item = Object.hasOwn(roles, role) ? roles[role] : undefined;
  if (!item || revision !== undefined && item.revision !== revision) throw Error("Unknown Business Stack revision.");
  return item;
}

export function businessStackCatalogue() {
  const items = Object.keys(roles).map(role => {
    const { revision, origin, digest, status, retired, capabilities, evidence, fallback } = entry(role);
    return { role, revision, origin, digest, status, retired, capabilities: [...capabilities], evidence: [...evidence], fallback };
  });
  return { router: { agent: null, origin: bundled.router.origin, digest: hash(JSON.stringify(bundled.router.hashes)) }, roles: items };
}

export function businessStackRole(business: string, role: string, agent: string, revision?: string): Role {
  if (!id.test(business) || !/^[a-z][a-z0-9-]{0,31}$/.test(agent)) throw Error("Invalid Business Stack assignment.");
  const item = entry(role, revision);
  if (item.status !== "approved" || item.retired) throw Error("Business Stack revision unavailable.");
  const name = "mako-" + role;
  const body = item.files["SKILL.md"]!;
  const description = body.split("\n").find(line => line.startsWith("description: "))?.slice(13);
  if (!description) throw Error("Business Stack description missing.");
  return { business, role, agent, skills: [{
    name, description: description.length <= 160 ? description : description.slice(0, 157).replace(/\s+\S*$/, "") + "...",
    requiredTools: [...item.capabilities],
    files: { "SKILL.md": item.hashes["SKILL.md"]!, "references/sources.md": item.hashes["sources.md"]! },
    origin: "business-stack:" + role + ":" + item.revision + ":" + item.digest,
    status: "active",
  }] };
}

export function businessStackContent(origin: string | undefined, file: string): string | undefined {
  if (!origin?.startsWith("business-stack:")) return;
  const [, role, revision, digest] = origin.split(":");
  if (!role || !revision || !digest) throw Error("Invalid Business Stack origin.");
  const item = entry(role, revision);
  if (item.digest !== digest) throw Error("Business Stack digest changed.");
  return file === "SKILL.md" ? item.files["SKILL.md"] : file === "references/sources.md" ? item.files["sources.md"] : undefined;
}

function schema(db: import("better-sqlite3").Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS business_stack_bindings (
    agent TEXT PRIMARY KEY, business TEXT NOT NULL, role TEXT NOT NULL, revision TEXT NOT NULL, digest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS business_stack_reviews (
    role TEXT NOT NULL, revision TEXT NOT NULL, digest TEXT NOT NULL, status TEXT NOT NULL,
    PRIMARY KEY(role,revision));
    CREATE TABLE IF NOT EXISTS business_stack_events (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, action TEXT NOT NULL, record TEXT NOT NULL);`);
}

function event(db: import("better-sqlite3").Database, action: string, record: unknown) {
  db.prepare("INSERT INTO business_stack_events(at,action,record) VALUES(?,?,?)").run(Date.now(), action, JSON.stringify(record));
}

// Call only after the caller has verified the funded Business membership and staffing authority.
export function bindBusinessStackRole(business: string, role: string, agent: string, revision?: string): Role {
  const assignment = businessStackRole(business, role, agent, revision);
  const item = entry(role, revision);
  operationStore(true, db => db.transaction(() => {
    schema(db);
    const review = db.prepare("SELECT status FROM business_stack_reviews WHERE role=? AND revision=?")
      .get(role, item.revision) as { status: string } | undefined;
    if (review && review.status !== "approved") throw Error("Business Stack revision was retired.");
    db.prepare("INSERT OR IGNORE INTO business_stack_reviews VALUES(?,?,?,'approved')").run(role,item.revision,item.digest);
    const old = db.prepare("SELECT * FROM business_stack_bindings WHERE agent=?").get(agent) as
      { business: string; role: string; revision: string; digest: string } | undefined;
    if (old && (old.business !== business || old.role !== role)) throw Error("Agent already has a different Business Stack assignment.");
    if (old?.revision === item.revision && old.digest === item.digest) return;
    db.prepare("INSERT OR REPLACE INTO business_stack_bindings VALUES(?,?,?,?,?)")
      .run(agent,business,role,item.revision,item.digest);
    event(db,"bind",{business,role,agent,revision:item.revision,digest:item.digest});
  }).immediate());
  return assignment;
}

// A review may withdraw or restore a bundled revision. No arbitrary text is accepted.
export function reviewBusinessStackRevision(role: string, revision: string, status: "approved" | "retired") {
  if (status !== "approved" && status !== "retired") throw Error("Invalid revision review.");
  const item = entry(role, revision);
  operationStore(true, db => db.transaction(() => {
    schema(db);
    db.prepare("INSERT OR REPLACE INTO business_stack_reviews VALUES(?,?,?,?)").run(role,revision,item.digest,status);
    event(db,"review",{role,revision,digest:item.digest,status});
  }).immediate());
}

export function businessStackAssignment(agent: string): Role | undefined {
  if (!existsSync(join(fleetDirectory(),"commercial-operation.db"))) return;
  return operationStore(false, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='business_stack_bindings'").get()) return;
    const row = db.prepare("SELECT * FROM business_stack_bindings WHERE agent=?").get(agent) as
      { business: string; role: string; revision: string; digest: string } | undefined;
    if (!row) return;
    const item = entry(row.role,row.revision);
    if (item.digest !== row.digest) throw Error("Business Stack binding digest changed.");
    const review = db.prepare("SELECT status,digest FROM business_stack_reviews WHERE role=? AND revision=?")
      .get(row.role,row.revision) as { status: string; digest: string } | undefined;
    if (!review || review.status !== "approved" || review.digest !== item.digest) throw Error("Business Stack revision was retired or changed.");
    return businessStackRole(row.business,row.role,agent,row.revision);
  });
}

export function assertBusinessStackPins(role: Role | undefined) {
  for (const skill of role?.skills ?? []) {
    if (!skill.origin?.startsWith("business-stack:")) continue;
    const [, name, revision, digest] = skill.origin.split(":");
    if (!name || !revision || entry(name,revision).digest !== digest) throw Error("Business Stack pin changed.");
    operationStore(false, db => {
      const row = db.prepare("SELECT status,digest FROM business_stack_reviews WHERE role=? AND revision=?")
        .get(name,revision) as { status: string; digest: string } | undefined;
      if (!row || row.status !== "approved" || row.digest !== digest) throw Error("Business Stack pin was revoked.");
    });
  }
}
