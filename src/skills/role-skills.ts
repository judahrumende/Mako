import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { openWorkspace } from "../agent/workspace.js";
import { assertBusinessStackPins, businessStackContent } from "./business-stack.js";

interface ApprovedSkill {
  name: string;
  description: string;
  requiredTools: string[];
  files: Record<string, string>;
  origin?: string;
  status?: "active" | "retired" | "untrusted";
  appliesTo?: string[];
}

export interface Role {
  business: string;
  role: string;
  agent: string;
  skills: ApprovedSkill[];
  catalogReportSchedule?: string;
}

const slug = /^[a-z][a-z0-9-]{0,63}$/;
const digest = /^[0-9a-f]{64}$/;
const toolName = /^[a-z][a-z0-9_]{0,63}$/;
const reference = /^references\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}\.md$/;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a skill manifest object.");
  return Object.fromEntries(Object.entries(value));
}

function string(value: unknown, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error("Invalid skill manifest value.");
  return value;
}

function skill(value: unknown): ApprovedSkill {
  const fields = object(value);
  const files = Object.fromEntries(Object.entries(object(fields.files)).sort().map(([name, hash]) => [
    string(name, /^SKILL\.md$|^references\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}\.md$/), string(hash, digest),
  ]));
  if (!files["SKILL.md"] || Object.keys(files).length > 13) throw new Error("A skill needs a body and at most twelve references.");
  if (!Array.isArray(fields.requiredTools) || fields.requiredTools.length > 12) throw new Error("Declare the skill's required tools.");
  const origin = fields.origin === undefined ? undefined : string(fields.origin, /^[^\p{Cc}<>]{1,160}$/u);
  const status = fields.status === undefined ? undefined : string(fields.status, /^(active|retired|untrusted)$/) as ApprovedSkill["status"];
  if (fields.appliesTo !== undefined && (!Array.isArray(fields.appliesTo) || fields.appliesTo.length > 12)) {
    throw new Error("Declare at most twelve applicability terms.");
  }
  const appliesTo = (fields.appliesTo as unknown[] | undefined)?.map(value => string(value, /^[a-z0-9][a-z0-9 -]{1,63}$/));
  return {
    name: string(fields.name, slug),
    description: string(fields.description, /^[^\p{Cc}<>]{1,160}$/u),
    requiredTools: fields.requiredTools.map(value => string(value, toolName)).sort(),
    files, origin, status, appliesTo,
  };
}

export function roleForAgent(fleet: string, agent: string): Role | undefined {
  const entry = fs.lstatSync(path.join(fleet, "skill-roles.json"), { throwIfNoEntry: false });
  if (!entry) return undefined;
  const raw: unknown = JSON.parse(openWorkspace(fleet, 512 * 1024).read("skill-roles.json"));
  const { roles } = object(raw);
  if (!Array.isArray(roles)) throw new Error("Expected a fleet skill roles list.");
  const agents = new Set<string>();
  const assignments = new Set<string>();
  const ownership = new Set<string>();
  let selected: Role | undefined;
  for (const value of roles) {
    const fields = object(value);
    const business = string(fields.business, slug);
    const role = string(fields.role, slug);
    const owner = string(fields.agent, /^[a-z][a-z0-9-]{0,31}$/);
    if (assignments.has(`${business}:${role}`) || agents.has(owner)) throw new Error("Assign one owner per role and one role per agent.");
    assignments.add(`${business}:${role}`);
    agents.add(owner);
    if (!Array.isArray(fields.skills) || fields.skills.length > 12) throw new Error("A role may have up to twelve skills.");
    const skills = fields.skills.map(skill);
    for (const item of skills) {
      const keys = [`${business}:name:${item.name}`, `${business}:body:${item.files["SKILL.md"]}`];
      if (keys.some(key => ownership.has(key))) throw new Error("A skill may only be assigned to one role per business.");
      for (const key of keys) ownership.add(key);
    }
    const catalogReportSchedule = fields.catalogReportSchedule === undefined
      ? undefined : string(fields.catalogReportSchedule, slug);
    if (owner === agent) selected = { business, role, agent: owner, skills, catalogReportSchedule };
  }
  return selected;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export interface JobSkillPin {
  name: string;
  origin: string;
  revision: string;
  viewed: boolean;
}

export interface JobSkillSnapshot {
  role?: Role;
  contents: Record<string, Record<string, string>>;
  inputHash?: string;
}

const ignoredWords = new Set(["the", "and", "for", "with", "from", "this", "that", "use", "using", "your", "into", "check", "approved"]);
function words(value: string): string[] {
  return (value.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter(word => word.length >= 3 && !ignoredWords.has(word))
    .map(word => word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word);
}

function applicable(item: ApprovedSkill, prompt: string): boolean {
  if (item.status && item.status !== "active") return false;
  if (item.origin?.startsWith("business-stack:")) return true;
  if (item.appliesTo?.length) return item.appliesTo.some(term => prompt.toLowerCase().includes(term));
  const terms = new Set(words(prompt));
  return words(item.name + " " + item.description).some(term => terms.has(term));
}

function snapshotTableExists(db: Database.Database): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='job_skill_snapshots'").get();
}

/** Freeze reviewed bytes before execution. Later manifest changes affect only new jobs. */
export function resolveJobSkillRole(db: Database.Database, jobId: string, fleet: string, assignment: Role | undefined,
  inputHash: string | undefined, prompt: string, virtual?: Record<string, string>): JobSkillSnapshot {
  db.exec(`CREATE TABLE IF NOT EXISTS job_skill_snapshots (
    job_id TEXT PRIMARY KEY REFERENCES agent_jobs(id), snapshot TEXT NOT NULL, viewed TEXT NOT NULL DEFAULT '[]'
  )`);
  const existing = db.prepare<[string], { snapshot: string }>("SELECT snapshot FROM job_skill_snapshots WHERE job_id=?").get(jobId);
  if (existing) {
    const saved = JSON.parse(existing.snapshot) as JobSkillSnapshot;
    assertBusinessStackPins(saved.role);
    if (saved.inputHash !== inputHash || saved.role?.business !== assignment?.business ||
        saved.role?.role !== assignment?.role || saved.role?.agent !== assignment?.agent) {
      throw new Error("The job's role or catalog inputs changed.");
    }
    return saved;
  }
  // Older workers recorded only a role fingerprint. Never adopt changed guidance
  // for an interrupted Job that already has such a fingerprint.
  const legacyTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='job_skill_roles'").get();
  if (legacyTable) {
    const legacy = db.prepare<[string], { fingerprint: string }>(
      "SELECT fingerprint FROM job_skill_roles WHERE job_id=?").get(jobId);
    if (legacy && legacy.fingerprint !== sha256(JSON.stringify({ role: assignment, inputHash }))) {
      throw new Error("The previously approved Job role changed.");
    }
  }
  const selected = assignment?.skills.filter(item => applicable(item, prompt)) ?? [];
  assertBusinessStackPins(assignment);
  const contents: JobSkillSnapshot["contents"] = {};
  for (const item of selected) {
    const files: Record<string, string> = {};
    for (const [file, hash] of Object.entries(item.files)) {
      const bundled = businessStackContent(item.origin, file);
      const body = bundled ?? (file === "SKILL.md" && virtual?.[item.name] !== undefined
        ? virtual[item.name]! : openWorkspace(fleet).read(`skills/${item.name}/${item.files["SKILL.md"]}/${file}`));
      if (Buffer.byteLength(body) > 12_000 || sha256(body) !== hash) throw new Error("Skill file failed verification.");
      files[file] = body;
    }
    contents[item.name] = files;
  }
  const snapshot: JobSkillSnapshot = { role: assignment && { ...assignment, skills: selected }, contents, inputHash };
  db.prepare("INSERT OR IGNORE INTO job_skill_snapshots(job_id,snapshot) VALUES (?,?)").run(jobId, JSON.stringify(snapshot));
  const stored = db.prepare<[string], { snapshot: string }>("SELECT snapshot FROM job_skill_snapshots WHERE job_id=?").get(jobId)!;
  return JSON.parse(stored.snapshot) as JobSkillSnapshot;
}

export function readJobSkillPins(db: Database.Database, jobId: string): JobSkillPin[] {
  if (!snapshotTableExists(db)) return [];
  const row = db.prepare<[string], { snapshot: string; viewed: string }>(
    "SELECT snapshot,viewed FROM job_skill_snapshots WHERE job_id=?").get(jobId);
  if (!row) return [];
  const snapshot = JSON.parse(row.snapshot) as JobSkillSnapshot;
  const viewed = new Set(JSON.parse(row.viewed) as string[]);
  return (snapshot.role?.skills ?? []).map(item => ({
    name: item.name, origin: item.origin ?? "role manifest", revision: item.files["SKILL.md"]!, viewed: viewed.has(item.name),
  }));
}

export function markJobSkillViewed(db: Database.Database, jobId: string, name: string): void {
  db.transaction(() => {
    const row = db.prepare<[string], { viewed: string }>("SELECT viewed FROM job_skill_snapshots WHERE job_id=?").get(jobId);
    if (!row) throw new Error("Job skill snapshot missing.");
    const names = new Set(JSON.parse(row.viewed) as string[]);
    names.add(name);
    db.prepare("UPDATE job_skill_snapshots SET viewed=? WHERE job_id=?").run(JSON.stringify([...names]), jobId);
  })();
}

export function roleSkills(fleet: string, role: Role, availableTools: ReadonlySet<string>, previouslyLoaded: readonly string[],
  snapshot?: JobSkillSnapshot, onViewed?: (name: string) => void) {
  assertBusinessStackPins(role);
  if (role.skills.some(item => item.origin?.startsWith("business-stack:") &&
      item.requiredTools.some(tool => !availableTools.has(tool)))) throw Error("A required Business Stack tool is unavailable.");
  const allowed = role.skills.filter(item => item.requiredTools.every(tool => availableTools.has(tool)));
  const loaded = new Set(previouslyLoaded);
  return {
    index: allowed.map(({ name, description }) => ({ name, description })),
    loaded,
    view(name: string, file: string): string {
      const item = allowed.find(candidate => candidate.name === name);
      if (!item || (file !== "SKILL.md" && !reference.test(file)) || !Object.hasOwn(item.files, file)) {
        throw new Error("Choose an available skill and an approved file.");
      }
      if (!loaded.has(name) && (file !== "SKILL.md" || loaded.size >= 3)) throw new Error("Load the skill body before its references.");
      const body = snapshot ? snapshot.contents[item.name]?.[file] :
        businessStackContent(item.origin, file) ?? openWorkspace(fleet).read(`skills/${item.name}/${item.files["SKILL.md"]}/${file}`);
      if (body === undefined) throw new Error("Pinned skill file missing.");
      if (Buffer.byteLength(body) > 12_000 || sha256(body) !== item.files[file]) throw new Error("Skill file failed verification.");
      if (file === "SKILL.md") onViewed?.(name);
      loaded.add(name);
      return JSON.stringify({ name, file, references: file === "SKILL.md" ? Object.keys(item.files).filter(entry => entry !== file) : [], content: body });
    },
  };
}
