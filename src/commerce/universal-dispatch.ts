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
import {agentDirectory,loadAgent,canRunUnattended} from "../local-config.js";
import {baselineRoster,type UniversalRole} from "./baseline-roster.js";
import {commercialEnabled,operationStore} from "./commercial-mandate.js";
import {commercialJobAllowed,withCommercialJobs} from "./team-dispatch.js";
import {currentCaseBinding,currentIntake,hasCaseJob} from "./universal-case-authority.js";
import {offerBusinessWork,dispatchBusinessWork,businessWorkClaims,withdrawBusinessWork} from "./work-claims.js";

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
      if(prior?.revision===input.revision){
        if(prior.source!==input.source || prior.evidence!==input.evidence || prior.observedAt!==input.observedAt)
          throw Error("Case revision already describes different evidence.");
        return id;
      }
      if(prior && prior.observedAt>input.observedAt)return id;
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
  if(!b){if(hasCaseJob(jobId))throw Error("Case assignment unavailable.");return;}
  if(b.managerId!==managerId || !commercialJobAllowed(managerId,jobId))throw Error("Case assignment unavailable.");
  const role=businessStackAssignment(b.agentId);
  if(role?.business!==b.businessId || role.role!==b.role)throw Error("Case procedure unavailable.");
  return role;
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
  const allCases=operationStore(false,db=>has(db,"universal_cases")?
    db.prepare<[],Case>("SELECT * FROM universal_cases ORDER BY observedAt,id").all():[]);
  const cases=operationStore(false,db=>allCases.filter(c=>currentIntake(db,c.id)));
  for(const businessId of new Set(allCases.map(c=>c.businessId))){
    for(const work of businessWorkClaims(businessId)){
      if(["completed","withdrawn"].includes(work.state))continue;
      const stale=operationStore(false,db=>{
        const b=db.prepare<[string],{caseId:string;revision:string}>(`SELECT caseId,revision FROM universal_case_jobs
          WHERE jobId GLOB ? LIMIT 1`).get("commercial-work-"+work.key+"-*");
        if(!b)return false;
        return !currentIntake(db,b.caseId) ||
          !db.prepare("SELECT 1 FROM universal_cases WHERE id=? AND revision=?").get(b.caseId,b.revision);
      });
      if(stale){
        try{withdrawBusinessWork(allCases.find(c=>c.businessId===businessId)!.managerId,work,"Source revision superseded",now);}
        catch{/* Preserve work for the current Manager to review. */}
      }
    }
  }
  for(const c of cases){
    try{
      const rows=team(c.businessId,c.managerId);
      const roles=c.kind==="damaged-dispute"?[...routes[c.kind],"customer-care" as const]:routes[c.kind];
      const reports:({role:UniversalRole;jobId:string;sourceRevision:string}&NonNullable<ReturnType<typeof resultFor>>)[]=[];
      for(const [index,role] of roles.entries()){
        const row=rows.find(r=>r.role===role);
        if(!row || !["waiting","active"].includes(row.status))throw Error("Role unavailable.");
        const support=operationStore(false,db=>supportFor(db,c,role));
        const source=support?.source??c.source;
        bindBusinessStackRole(c.businessId,role,row.agentId);
        const synthesis=c.kind==="damaged-dispute" && index===3;
        const prompt=[
          "Use the approved "+role+" procedure for this bounded Business case. Return only JSON with evidence (source IDs), blocker, next and proposal. Do not send, purchase, publish, release or charge. Cite only the supplied source ID. State missing evidence explicitly.",
          synthesis?"As the Care lead, combine the helper findings into one response draft for Manager review. Do not claim settlement or delivery without proof.":
            c.kind==="damaged-dispute"?"Triage the question and return findings only. Do not draft a customer reply.":
              role==="offer-analyst"?"Propose one specific correction for review without publishing.":"Return a bounded recommendation and the next check.",
          JSON.stringify({businessId:c.businessId,subject:c.subject,source,revision:c.revision,role,
            question:synthesis?"Coordinate the Care response":index ? questions[role] : c.kind,
            evidence:support?.evidence??(index && !synthesis ? "No matched supporting record is available. Do not infer delivery or settlement." : c.evidence),
            findings:synthesis?reports.filter(r=>r.role!=="customer-care").map(({role,blocker,next,proposal})=>({role,blocker,next,proposal})):undefined})
        ].join("\n");
        const work=offerBusinessWork(c.managerId,{businessId:c.businessId,
          subject:{kind:"universal-case-review",id:c.id+"-"+hash(c.revision)},action:synthesis?"care-synthesis":role,
          revision:hash(c.revision),eligible:[c.managerId],prompt,dueAt:c.observedAt});
        const jobId=work.jobId??"commercial-work-"+work.key+"-"+(work.generation+1);
        operationStore(true,db=>{
          schema(db);
          db.prepare("INSERT OR IGNORE INTO universal_case_jobs VALUES(@jobId,@caseId,@revision,@role,@agentId,@managerId,@businessId)")
            .run({jobId,caseId:c.id,revision:c.revision,role,agentId:row.agentId,managerId:c.managerId,businessId:c.businessId});
        });
        const config=loadAgent(agentDirectory(c.managerId)), model=approvedModelSpending(config).monetary;
        if(!canRunUnattended(config) || model?.provider!=="openai" || !model.automatic)throw Error("Funding unavailable.");
        if(work.state==="ready" || work.state==="assigned"){
          if(queued.length)break;
          const claimed=dispatchBusinessWork(c.businessId,c.managerId,now);
          if(claimed?.key===work.key){queued.push(claimed.jobId);break;}
        }
        const job=withCommercialJobs(c.managerId,jobs=>jobs.get(jobId),true);
        if(!job || job.state==="queued" || job.state==="running")break;
        if(work.state!=="completed")break;
        if(job.state!=="succeeded" || jobResolvedByOwner(job))throw Error("Review Job outcome.");
        if(work.output!==job.output)throw Error("Job and claim evidence differ.");
        const verified=resultFor(job.output,source);
        if(!verified)throw Error("Job evidence requires review.");
        reports.push({role,jobId,sourceRevision:c.revision,...verified});
        if(index===roles.length-1){
          const report=JSON.stringify({caseId:c.id,revision:c.revision,results:reports,
            next:"Manager reviews the coordinated proposal. Existing services retain effect authority."});
          withCommercialJobs(c.managerId,jobs=>jobs.enqueueOnce("commercial-team-case-"+hash([c.id,c.revision])+"-case-report",
            "Review coordinated case "+c.id,report));
        }
      }
    }catch{blocked.push(c.id);}
  }
  return {queued,blocked};
}
