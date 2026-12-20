import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { openWorkspace } from "../agent/workspace.js";
import { roleForAgent, type Role, type JobSkillSnapshot } from "./role-skills.js";
import { catalogLearningProcedure, testCatalogRecipe, validatedRoleSource, validatedRoleSources } from "./role-learning.js";

const skillName = "catalog-report-correction";
const recipes = [
  catalogLearningProcedure,
  catalogLearningProcedure + " Check every changed, added and removed SKU before marking the report complete.",
];
const hash = (value:string) => createHash("sha256").update(value).digest("hex");

function store<T>(write:boolean, fn:(db:Database.Database)=>T): T | undefined {
  const file=path.join(fleetDirectory(),"shared-learning.db");
  const entry=fs.lstatSync(file,{throwIfNoEntry:false});
  if (entry && !entry.isFile()) throw Error("Invalid shared learning store.");
  if (!entry && !write) return undefined;
  if (write) fs.mkdirSync(fleetDirectory(),{recursive:true,mode:0o700});
  const db=new Database(file,{readonly:!write,fileMustExist:!write,timeout:1000});
  try {
    if(write) {
      fs.chmodSync(file,0o600);
      db.exec(`
        CREATE TABLE IF NOT EXISTS shared_versions (
          version INTEGER PRIMARY KEY, target TEXT NOT NULL, business TEXT NOT NULL, role TEXT NOT NULL,
          origin TEXT NOT NULL, author TEXT NOT NULL, reviewer TEXT NOT NULL, sourceScope TEXT NOT NULL, sourceVersion INTEGER NOT NULL,
          recipe INTEGER NOT NULL, digest TEXT NOT NULL, tests TEXT NOT NULL, status TEXT NOT NULL,
          previous INTEGER, created INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS shared_reviews (
          id INTEGER PRIMARY KEY, version INTEGER NOT NULL, actor TEXT NOT NULL, decision TEXT NOT NULL, at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS shared_outcomes (
          version INTEGER NOT NULL, job TEXT NOT NULL, verified INTEGER NOT NULL, at INTEGER NOT NULL,
          PRIMARY KEY(version,job)
        );
      `);
    }
    return fn(db);
  } finally { db.close(); }
}

type Shared = {version:number;target:string;business:string;role:string;origin:string;author:string;reviewer:string;
  sourceScope:string;sourceVersion:number;recipe:number;digest:string;tests:string;status:string;previous:number|null};

function targetRole(agent:unknown): Role {
  if(typeof agent!=="string" || !/^[a-z][a-z0-9-]{0,31}$/.test(agent)) throw Error("Invalid target.");
  const target=roleForAgent(fleetDirectory(),agent);
  if(!target?.catalogReportSchedule) throw Error("Target role does not support catalog guidance.");
  return target;
}

// This command is exposed only to the Chief's queued work. All content comes
// from the fixed recipe registry, never from source evidence or model text.
export function sharedLearningCommand(actor:string, command:Record<string,unknown>): unknown {
  if(actor!=="chief-of-staff") throw Error("Chief review required.");
  const allowed = command.action==="list" ? ["action"] : command.action==="share"
    ? ["action","source","version","target","recipe"] : command.action==="rollback" ? ["action","target","version"] : [];
  if (!allowed.length || Object.keys(command).some(key=>!allowed.includes(key))) throw Error("Unsupported sharing action or authority.");
  if(command.action==="list") {
    if (!fs.existsSync(path.join(fleetDirectory(),"skill-roles.json"))) return {versions:[],sources:[],targets:[]};
    const manifest=JSON.parse(openWorkspace(fleetDirectory(),512*1024).read("skill-roles.json")) as {roles:{agent:string}[]};
    const roles=manifest.roles.map(item=>roleForAgent(fleetDirectory(),item.agent))
      .filter((role):role is Role=>!!role && !!role.catalogReportSchedule);
    const sources=roles.flatMap(role=>validatedRoleSources(role.agent));
    const targets=roles.map(({agent,business,role})=>({agent,business,role}));
    const history=store(false,db=>({
    versions:db.prepare("SELECT * FROM shared_versions ORDER BY version DESC").all().map(raw=>{
      const row=raw as Shared;
      return {...row,tests:JSON.parse(row.tests),outcomes:db.prepare(
        "SELECT job,verified,at FROM shared_outcomes WHERE version=? ORDER BY at").all(row.version),
        reviews:db.prepare("SELECT actor,decision,at FROM shared_reviews WHERE version=? ORDER BY id").all(row.version)};
    })
  })) ?? {versions:[]};
    return {...history,sources,targets};
  }
  if(command.action==="share") {
    const target=targetRole(command.target);
    if(typeof command.source!=="string" || typeof command.version!=="number") throw Error("Source version required.");
    const source=validatedRoleSource(command.source,command.version);
    if(source.business===target.business || source.role!==target.role) throw Error("Guidance scope does not match.");
    const recipe=command.recipe===undefined ? 0 : command.recipe;
    if(typeof recipe!=="number" || !Number.isInteger(recipe) || !recipes[recipe]) throw Error("Unsupported recipe.");
    const tests=testCatalogRecipe();
    if(!Object.values(tests).every(Boolean)) throw Error("Guidance failed validation.");
    const body=recipes[recipe]!;
    // A recipe cannot introduce tools, permissions, or arbitrary instructions.
    const origin=hash(JSON.stringify(source));
    return store(true,db=>db.transaction(()=>{
      const duplicate=db.prepare("SELECT version,status FROM shared_versions WHERE target=? AND origin=? AND recipe=?")
        .get(target.agent,origin,recipe) as {version:number;status:string}|undefined;
      if(duplicate) {
        if(duplicate.status!=="active") throw Error("A retired or superseded revision cannot be shared again.");
        return {version:duplicate.version,status:duplicate.status};
      }
      const previous=db.prepare("SELECT version FROM shared_versions WHERE target=? AND business=? AND role=? AND status='active'")
        .get(target.agent,target.business,target.role) as {version:number}|undefined;
      db.prepare("UPDATE shared_versions SET status='superseded' WHERE target=? AND business=? AND role=? AND status='active'")
        .run(target.agent,target.business,target.role);
      const result=db.prepare(`INSERT INTO shared_versions
        (target,business,role,origin,author,reviewer,sourceScope,sourceVersion,recipe,digest,tests,status,previous,created)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'active',?,?)`).run(target.agent,target.business,target.role,origin,source.agent,
          source.reviewer,source.business+":"+source.role,source.version,recipe,hash(body),JSON.stringify(tests),previous?.version??null,Date.now());
      const version=Number(result.lastInsertRowid);
      db.prepare("INSERT INTO shared_reviews(version,actor,decision,at) VALUES(?,?,'share',?)").run(version,actor,Date.now());
      return {version,status:"active"};
    }).immediate());
  }
  if(command.action==="rollback") {
    const target=targetRole(command.target);
    if(typeof command.version!=="number" || !Number.isSafeInteger(command.version)) throw Error("Version required.");
    return store(true,db=>db.transaction(()=>{
      const row=db.prepare<[number,string,string,string],Shared>(`SELECT * FROM shared_versions
        WHERE version=? AND target=? AND business=? AND role=?`).get(command.version as number,target.agent,target.business,target.role);
      if(!row || row.status!=="active") throw Error("Only the active revision can be retired.");
      db.prepare("UPDATE shared_versions SET status='retired' WHERE version=?").run(row.version);
      let previous=row.previous;
      let restored:number|null=null;
      while(previous!==null) {
        const prior=db.prepare<[number,string,string,string],Shared>(`SELECT * FROM shared_versions
          WHERE version=? AND target=? AND business=? AND role=?`).get(previous,target.agent,target.business,target.role);
        if(!prior) break;
        const outcomes=db.prepare("SELECT verified FROM shared_outcomes WHERE version=?").all(prior.version) as {verified:number}[];
        if(prior.status==="superseded" && recipes[prior.recipe] && hash(recipes[prior.recipe]!)===prior.digest &&
            outcomes.some(o=>o.verified===1) && !outcomes.some(o=>o.verified===0) &&
            Object.values(testCatalogRecipe()).every(Boolean)) {
          restored=prior.version;
          db.prepare("UPDATE shared_versions SET status='active' WHERE version=?").run(restored);
          db.prepare("INSERT INTO shared_reviews(version,actor,decision,at) VALUES(?,?,'restore',?)").run(restored,actor,Date.now());
          break;
        }
        previous=prior.previous;
      }
      db.prepare("INSERT INTO shared_reviews(version,actor,decision,at) VALUES(?,?,'retire',?)").run(row.version,actor,Date.now());
      return {version:row.version,status:"retired",restored};
    }).immediate());
  }
  throw Error("Unsupported sharing action.");
}

export function activeSharedLearning(role:Role|undefined) {
  if(!role?.catalogReportSchedule || role.skills.length>=12 || role.skills.some(s=>s.name===skillName)) return undefined;
  return store(false,db=>{
    const row=db.prepare<[string,string,string],Shared>(`SELECT * FROM shared_versions
      WHERE target=? AND business=? AND role=? AND status='active' ORDER BY version DESC LIMIT 1`)
      .get(role.agent,role.business,role.role);
    if(!row) return undefined;
    const body=recipes[row.recipe];
    if(!body || hash(body)!==row.digest || !Object.values(testCatalogRecipe()).every(Boolean)) throw Error("Shared guidance failed verification.");
    return {body,item:{name:skillName,description:"Compare approved supplier catalogs and verify the report",
      requiredTools:["prepare_catalog_report"],files:{"SKILL.md":row.digest},origin:`Chief shared guidance v${row.version}`,
      status:"active" as const,appliesTo:["catalog"]}};
  });
}

// Use the frozen Job snapshot, including on resumed Jobs, to attribute outcomes.
export function recordSharedOutcome(snapshot:JobSkillSnapshot, job:string, verified:boolean) {
  const pin=snapshot.role?.skills.find(s=>s.name===skillName && /^Chief shared guidance v[1-9][0-9]*$/.test(s.origin??""));
  if(!pin) return;
  const version=Number(pin.origin!.split("v").at(-1));
  store(true,db=>{
    const row=db.prepare<[number],Shared>("SELECT * FROM shared_versions WHERE version=?").get(version);
    if(!row || row.target!==snapshot.role?.agent || row.business!==snapshot.role.business ||
      row.role!==snapshot.role.role || row.digest!==pin.files["SKILL.md"]) throw Error("Shared Job pin mismatch.");
    db.prepare("INSERT OR IGNORE INTO shared_outcomes(version,job,verified,at) VALUES(?,?,?,?)").run(version,job,+verified,Date.now());
  });
}
