import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { openWorkspace } from "../agent/workspace.js";

interface ApprovedSkill {
  name: string;
  description: string;
  requiredTools: string[];
  files: Record<string, string>;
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
  return {
    name: string(fields.name, slug),
    description: string(fields.description, /^[^\p{Cc}<>]{1,160}$/u),
    requiredTools: fields.requiredTools.map(value => string(value, toolName)).sort(),
    files,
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

export function pinSkillRole(db: Database.Database, jobId: string, role: Role | undefined, inputHash: string | undefined): boolean {
  db.exec(`CREATE TABLE IF NOT EXISTS job_skill_roles (
    job_id TEXT PRIMARY KEY REFERENCES agent_jobs(id), fingerprint TEXT NOT NULL
  )`);
  const fingerprint = sha256(JSON.stringify({ role, inputHash }));
  db.prepare("INSERT OR IGNORE INTO job_skill_roles VALUES (?, ?)").run(jobId, fingerprint);
  return db.prepare("SELECT fingerprint FROM job_skill_roles WHERE job_id = ?").pluck().get(jobId) === fingerprint;
}

export function roleSkills(fleet: string, role: Role, availableTools: ReadonlySet<string>, previouslyLoaded: readonly string[]) {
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
      const body = openWorkspace(fleet).read(`skills/${item.name}/${item.files["SKILL.md"]}/${file}`);
      if (Buffer.byteLength(body) > 12_000 || sha256(body) !== item.files[file]) throw new Error("Skill file failed verification.");
      loaded.add(name);
      return JSON.stringify({ name, file, references: file === "SKILL.md" ? Object.keys(item.files).filter(entry => entry !== file) : [], content: body });
    },
  };
}
