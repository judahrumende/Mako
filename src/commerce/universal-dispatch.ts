import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {fleetPaused} from "../state/fleet-state.js";
import {jobResolvedByOwner} from "../state/jobs.js";
import {bindBusinessStackRole,businessStackAssignment} from "../skills/business-stack.js";
import {approvedModelSpending} from "../inference/approved-model-spending.js";
import {openAiStatus} from "../inference/openai-session.js";
import {remainingMonthlyAllowance} from "../state/provider-usage.js";
import {agentDirectory,loadAgent,canRunUnattended} from "../local-config.js";
import {baselineRoster,type UniversalRole} from "./baseline-roster.js";
import {commercialEnabled,operationStore} from "./commercial-mandate.js";
import {commercialJobAllowed,withCommercialJobs} from "./team-dispatch.js";
import {currentCaseBinding,currentIntake} from "./universal-case-authority.js";

type Kind="discovery"|"enquiry"|"order"|"receipt"|"complaint"|"offer-contradiction"|"damaged-dispute";
export type BusinessCaseInput={businessId:string;managerId:string;subject:string;kind:Kind;revision:string;
  observedAt:number;source:string;evidence:string;support?:Partial<Record<UniversalRole,{source:string;evidence:string}>>};
const routes:Record<Kind,UniversalRole[]>={
  discovery:["customer-finder"],enquiry:["sales-assistant"],order:["delivery-coordinator"],
  receipt:["money-monitor"],complaint:["customer-care"],"offer-contradiction":["offer-analyst"],
  "damaged-dispute":["customer-care","delivery-coordinator","money-monitor"]
};
type Case=BusinessCaseInput & {id:string};
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0,32);
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS universal_cases(
    id TEXT PRIMARY KEY,businessId TEXT NOT NULL,managerId TEXT NOT NULL,subject TEXT NOT NULL,
    kind TEXT NOT NULL,revision TEXT NOT NULL,observedAt INTEGER NOT NULL,source TEXT NOT NULL,evidence TEXT NOT NULL,
    UNIQUE(businessId,subject,kind));
    CREATE TABLE IF NOT EXISTS universal_case_jobs(
    jobId TEXT PRIMARY KEY,caseId TEXT NOT NULL,revision TEXT NOT NULL,role TEXT NOT NULL,
    agentId TEXT NOT NULL,managerId TEXT NOT NULL,businessId TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS universal_case_support(
    caseId TEXT NOT NULL,revision TEXT NOT NULL,role TEXT NOT NULL,source TEXT NOT NULL,evidence TEXT NOT NULL,
    PRIMARY KEY(caseId,revision,role));`);
}
function has(db:Database.Database,name:string){return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);}
function team(businessId:string,managerId:string){
  const rows=baselineRoster(businessId);
  if(!rows.length || rows.some(r=>r.managerId!==managerId))throw Error("Business Manager scope denied.");
  return rows;
}
// The source adapter records observations only. It cannot authorize an effect.
export function recordBusinessCase(input:BusinessCaseInput){
  if(!input || !Object.hasOwn(routes,input.kind) || !Number.isSafeInteger(input.observedAt) || input.observedAt<=0 ||
    [input.subject,input.revision,input.source,input.evidence].some(s=>typeof s!=="string" || !s.trim() || s.length>1000))
    throw Error("Invalid case evidence.");
  team(input.businessId,input.managerId);
  if(input.support && Object.entries(input.support).some(([role,s])=>
    !routes[input.kind].includes(role as UniversalRole) || !s || typeof s.source!=="string" ||
    !s.source.trim() || s.source.length>1000 || typeof s.evidence!=="string" || s.evidence.length>1000))
    throw Error("Invalid supporting evidence.");
  const id="case-"+hash([input.businessId,input.subject,input.kind]);
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const prior=db.prepare<[string],Case>("SELECT * FROM universal_cases WHERE id=?").get(id);
      if(prior && (prior.observedAt>input.observedAt || prior.revision===input.revision))return id;
      db.prepare(`INSERT INTO universal_cases VALUES(@id,@businessId,@managerId,@subject,@kind,@revision,@observedAt,@source,@evidence)
        ON CONFLICT(id) DO UPDATE SET managerId=excluded.managerId,revision=excluded.revision,
        observedAt=excluded.observedAt,source=excluded.source,evidence=excluded.evidence`).run({...input,id});
      for(const [role,s] of Object.entries(input.support??{})){
        if(s)db.prepare("INSERT OR IGNORE INTO universal_case_support VALUES(?,?,?,?,?)")
          .run(id,input.revision,role,s.source,s.evidence);
      }
      return id;
    }).immediate();
  });
}
function supportFor(db:Database.Database,c:Case,role:UniversalRole){
  return db.prepare<[string,string,string],{source:string;evidence:string}>(
    "SELECT source,evidence FROM universal_case_support WHERE caseId=? AND revision=? AND role=?")
    .get(c.id,c.revision,role);
}
export function caseJobRole(managerId:string,jobId:string){
  const b=currentCaseBinding(jobId);
  if(!b)return;
  if(!commercialJobAllowed(managerId,jobId))throw Error("Case assignment unavailable.");
  return businessStackAssignment(b.agentId);
}
function resultFor(output:string|undefined|null,source:string){
  try{
    const r=JSON.parse(output??"") as {evidence:unknown;blocker:unknown;next:unknown;proposal:unknown};
    if(!Array.isArray(r.evidence) || !r.evidence.length || r.evidence.some(e=>e!==source) ||
      typeof r.blocker!=="string" || typeof r.next!=="string" || !r.next.trim() ||
      typeof r.proposal!=="string" || !r.proposal.trim())return;
    return {evidence:r.evidence,blocker:r.blocker.slice(0,500),next:r.next.slice(0,500),proposal:r.proposal.slice(0,1000)};
  }catch{return;}
}
const questions:Partial<Record<UniversalRole,string>>={
  "delivery-coordinator":"Check delivery proof and identify the next verification step.",
  "money-monitor":"Check the disputed amount against settlement evidence. Preserve unknown or reversed states."
};
export function dispatchBusinessCases(now:number){
  const queued:string[]=[], blocked:string[]=[];
  if(!Number.isSafeInteger(now) || !commercialEnabled() || fleetPaused() || !openAiStatus().connected ||
    !existsSync(join(fleetDirectory(),"commercial-operation.db")))return {queued,blocked};
  const cases=operationStore(false,db=>has(db,"universal_cases")?
    db.prepare<[],Case>("SELECT * FROM universal_cases ORDER BY observedAt,id").all().filter(c=>currentIntake(db,c.id)):[]);
  for(const c of cases){
    try{
      const rows=team(c.businessId,c.managerId);
      const roles=routes[c.kind];
      const reports:unknown[]=[];
      for(const [index,role] of roles.entries()){
        const row=rows.find(r=>r.role===role);
        if(!row || !["waiting","active"].includes(row.status))throw Error("Role unavailable.");
        const jobId="commercial-team-case-"+hash([c.id,c.revision,role]);
        const support=operationStore(false,db=>supportFor(db,c,role));
        const source=support?.source??c.source;
        bindBusinessStackRole(c.businessId,role,row.agentId);
        const prompt=[
          "Use the approved "+role+" procedure for this bounded Business case. Return only JSON with evidence (source IDs), blocker, next and proposal. Do not send, purchase, publish, release or charge.",
          JSON.stringify({businessId:c.businessId,subject:c.subject,source,revision:c.revision,role,
            question:index ? questions[role] : c.kind,evidence:support?.evidence??(index ? "No matched supporting record is available. Do not infer delivery or settlement." : c.evidence)})
        ].join("\n");
        operationStore(true,db=>{
          schema(db);
          db.prepare("INSERT OR IGNORE INTO universal_case_jobs VALUES(@jobId,@caseId,@revision,@role,@agentId,@managerId,@businessId)")
            .run({jobId,caseId:c.id,revision:c.revision,role,agentId:row.agentId,managerId:c.managerId,businessId:c.businessId});
        });
        const config=loadAgent(agentDirectory(c.managerId)), model=approvedModelSpending(config).monetary;
        if(!canRunUnattended(config) || model?.provider!=="openai" || !model.automatic)throw Error("Funding unavailable.");
        const job=withCommercialJobs(c.managerId,(jobs,db)=>{
          const existing=jobs.get(jobId);
          if(existing)return existing;
          if(queued.length || jobs.running() || jobs.next(false) || !commercialEnabled() || fleetPaused())return;
          if(remainingMonthlyAllowance(db,model.budget)<model.budget.maxRequestNanos)throw Error("Allowance exhausted.");
          jobs.enqueueOnce(jobId,prompt);
          queued.push(jobId);
          return jobs.get(jobId);
        });
        if(!job || job.state==="queued" || job.state==="running")break;
        if(job.state!=="succeeded" || jobResolvedByOwner(job))throw Error("Review Job outcome.");
        const verified=resultFor(job.output,source);
        if(!verified)throw Error("Job evidence requires review.");
        reports.push({role,jobId,...verified});
        if(index===roles.length-1){
          const report=JSON.stringify({caseId:c.id,revision:c.revision,results:reports,
            next:"Manager reviews the coordinated proposal. Existing services retain effect authority."});
          withCommercialJobs(c.managerId,jobs=>jobs.enqueueOnce(jobId+"-case-report","Review coordinated case "+c.id,report));
        }
      }
    }catch{blocked.push(c.id);}
  }
  return {queued,blocked};
}
