import {recordBusinessWorkQualityFailure} from "./business-work-report.js";
import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory,agentDirectory} from "../fleet-paths.js";
import {loadAgent} from "../local-config.js";
import {approvedModelSpending} from "../inference/approved-model-spending.js";
import {jobAttempts,remainingMonthlyAllowance} from "../state/provider-usage.js";
import {fulfilService,verifyService} from "./service-catalog.js";
import {operationStore} from "./commercial-store.js";
import {commercialAcceptedOrderReferences} from "./commercial-funnel.js";
import {paidResult,preflight,verifiedOutput} from "./service-orders.js";
import {businessWorkMember,businessWorkScope,withCommercialJobs} from "./team-dispatch.js";
import {offerBusinessWork,businessWorkClaims,withdrawBusinessWork} from "./work-claims.js";

type Range={id:string;start:number;end:number;output:string;dependsOn:string[]};
type Part={id:string;content:string};
type Delivery=ReturnType<typeof fulfilService>;
type Plan={reference:string;version:number;businessId:string;managerId:string;sourceRevision:string;
  assemblerId:string;releaseOwnerId:string;budgetNanos:number;ranges:Range[];
  transformation:"csv-cleanup";coverage:{start:0;end:number};ordering:"source-first-seen";
  qualityChecks:readonly ["coverage","header","deduplication","formula-escaping","serial-equivalence"]};
type Attempt={unitId:string;number:number;agentId:string;ceiling:number;workKey:string|null;verifiedHash:string|null};
type StoredPlan={body:string;state:string;assembly:string|null;assemblyHash:string|null};
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const identity=(s:unknown)=>typeof s==="string" && /^[a-zA-Z0-9_-]{1,80}$/.test(s);
function requireTime(now:number){
  if(!Number.isSafeInteger(now)||now<0)throw Error("Invalid partition time.");
}

export function planCsvPartitions(input:string,ranges:Range[]){
  fulfilService("csv-cleanup",input);
  const lines=input.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n").replace(/\n$/,"").split("\n");
  if(lines.some(line=>!line.trim() || (line.match(/"/g)?.length??0)%2!==0))
    throw Error("Partitioning requires one complete CSV record per line.");
  if(!Array.isArray(ranges)||ranges.length<2||ranges.length>100||
     new Set(ranges.map(r=>r.id)).size!==ranges.length ||
     new Set(ranges.map(r=>r.output)).size!==ranges.length) throw Error("Distinct independent outputs required.");
  let end=0;
  const result=[...ranges].sort((a,b)=>a.start-b.start).map(r=>{
    if(!identity(r.id)||!identity(r.output)||!Array.isArray(r.dependsOn)||r.dependsOn.length ||
       !Number.isSafeInteger(r.start)||!Number.isSafeInteger(r.end)||r.start!==end||
       r.end<=r.start||r.end>lines.length-1) throw Error("Ranges must cover the source once without dependencies.");
    end=r.end;
    const source=[lines[0],...lines.slice(r.start+1,r.end+1)].join("\n");
    return {...r,source};
  });
  if(end!==lines.length-1)throw Error("Missing source coverage.");
  return result;
}

export function assembleCsvPartitions(input:string,ranges:Range[],parts:Part[]):Delivery{
  const units=planCsvPartitions(input,ranges);
  if(!Array.isArray(parts)||parts.length!==units.length||new Set(parts.map(p=>p.id)).size!==units.length)
    throw Error("Missing or duplicate parts. Repair the affected unit.");
  const byId=new Map(parts.map(p=>[p.id,p.content]));
  let header="";
  const rows=new Set<string>();
  for(const unit of units){
    const content=byId.get(unit.id);
    const expected=fulfilService("csv-cleanup",unit.source);
    if(content!==expected.content)throw Error("Unverified part "+unit.id+". Repair this unit.");
    const [first,...data]=content.split("\r\n").slice(0,-1);
    if(header && header!==first)throw Error("Inconsistent CSV headers.");
    header=first;
    for(const row of data)rows.add(row);
  }
  const output={filename:"cleaned.csv",mime:"text/csv",content:[header,...rows].join("\r\n")+"\r\n"};
  if(!verifyService("csv-cleanup",input,output))throw Error("Assembly differs from the serial result. Review coverage.");
  return output;
}

function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS business_partitions(
    reference TEXT NOT NULL,version INTEGER NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL,
    assembly TEXT,assemblyHash TEXT,PRIMARY KEY(reference,version));
    CREATE UNIQUE INDEX IF NOT EXISTS active_business_partition ON business_partitions(reference) WHERE state!='superseded';
    CREATE TABLE IF NOT EXISTS business_partition_attempts(
    reference TEXT NOT NULL,version INTEGER NOT NULL,unitId TEXT NOT NULL,number INTEGER NOT NULL,
    agentId TEXT NOT NULL,ceiling INTEGER NOT NULL,workKey TEXT,verifiedHash TEXT,
    PRIMARY KEY(reference,version,unitId,number));
    CREATE TABLE IF NOT EXISTS business_partition_events(
    sequence INTEGER PRIMARY KEY,reference TEXT NOT NULL,version INTEGER NOT NULL,at INTEGER NOT NULL,
    event TEXT NOT NULL,evidence TEXT NOT NULL);`);
}
function write<T>(fn:(db:Database.Database)=>T){
  return operationStore(true,db=>{schema(db);return db.transaction(()=>fn(db)).immediate();});
}
function read<T>(fn:(db:Database.Database)=>T):T{
  return operationStore(false,db=>db.transaction(()=>fn(db))());
}
function has(db:Database.Database,name:string){
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);
}
function active(db:Database.Database,reference:string){
  const row=has(db,"business_partitions")?db.prepare<[string],StoredPlan>(
    "SELECT * FROM business_partitions WHERE reference=? AND state!='superseded'").get(reference):undefined;
  if(!row)throw Error("No active partition plan.");
  return {...row,plan:JSON.parse(row.body) as Plan};
}
function attempts(db:Database.Database,plan:Plan):Attempt[]{
  return db.prepare<[string,number],Attempt>(`SELECT unitId,number,agentId,ceiling,workKey,verifiedHash
    FROM business_partition_attempts WHERE reference=? AND version=? ORDER BY number`).all(plan.reference,plan.version);
}
function event(db:Database.Database,p:Plan,now:number,name:string,evidence:string){
  db.prepare("INSERT INTO business_partition_events(reference,version,at,event,evidence) VALUES(?,?,?,?,?)")
    .run(p.reference,p.version,now,name,evidence);
}
function sourceRevision(db:Database.Database,row:Parameters<Parameters<typeof paidResult>[1]>[1]){
  const accepted=has(db,"accepted_proposals")?db.prepare(
    "SELECT * FROM accepted_proposals WHERE reference=?").get(row.reference):null;
  return digest(JSON.stringify([row.reference,row.serviceId,row.input,row.fingerprint,row.scope,
    row.invoice,row.messageId,row.replyId,row.priceCents,row.gstCents,accepted]));
}
function withSource<T>(reference:string,fn:(input:string,revision:string,output:string|null)=>T):T{
  return paidResult(reference,(db,row)=>{
    preflight(db,row);
    if(row.serviceId!=="csv-cleanup")throw Error("Only CSV cleanup supports partitioning.");
    return fn(row.input,sourceRevision(db,row),row.output);
  });
}
function manager(businessId:string,id:string){
  if(!businessWorkMember(businessId,id,true))throw Error("Current Business Manager required.");
}
function ceiling(businessId:string,agentId:string){
  if(!businessWorkMember(businessId,agentId))throw Error("Eligible Business Agent required.");
  const config=loadAgent(agentDirectory(agentId));
  const policy=approvedModelSpending(config).monetary;
  if(policy?.provider!=="openai"||!policy.automatic)throw Error("Capped API authority required.");
  return withCommercialJobs(agentId,(_jobs,db)=>{
    if(remainingMonthlyAllowance(db,policy.budget)<policy.budget.maxRequestNanos)throw Error("Agent budget unavailable.");
    return policy.budget.maxRequestNanos;
  },true);
}

export function createBusinessPartition(managerId:string,request:{
  reference:string;businessId:string;expectedVersion:number;assemblerId:string;releaseOwnerId:string;
  budgetNanos:number;ranges:(Range & {agentId:string})[];
},now:number){
  requireTime(now);
  const businessId=businessWorkScope(request.businessId).id;
  manager(businessId,managerId);
  if(!commercialAcceptedOrderReferences(businessId,managerId,now).includes(request.reference))
    throw Error("Order does not belong to this Business.");
  if(!Number.isSafeInteger(request.budgetNanos)||request.budgetNanos<=0 ||
     !Number.isSafeInteger(request.expectedVersion)||request.expectedVersion<0 ||
     !businessWorkMember(businessId,request.assemblerId)||!businessWorkMember(businessId,request.releaseOwnerId))
    throw Error("Valid budget and accountable owners required.");
  const caps=request.ranges.map(r=>ceiling(businessId,r.agentId));
  for(const agentId of new Set(request.ranges.map(r=>r.agentId))){
    const config=loadAgent(agentDirectory(agentId)),policy=approvedModelSpending(config).monetary;
    if(policy?.provider!=="openai")throw Error("Capped API authority required.");
    const needed=caps.reduce((sum,cap,i)=>sum+(request.ranges[i].agentId===agentId?cap:0),0);
    withCommercialJobs(agentId,(_jobs,db)=>{
      if(remainingMonthlyAllowance(db,policy.budget)<needed)throw Error("Agent budget cannot cover assigned units.");
    },true);
  }
  if(caps.reduce((a,b)=>a+b,0)>request.budgetNanos)throw Error("Shared budget cannot reserve all units.");
  return withSource(request.reference,(input,revision,output)=>{
    if(output!==null)throw Error("Order already fulfilled.");
    const units=planCsvPartitions(input,request.ranges);
    if(units.some(u=>u.source.length>3600))throw Error("Split oversized units before planning.");
    return write(db=>{
      const prior=has(db,"business_partitions")?db.prepare<[string],{version:number;state:string;body:string}>(
        "SELECT version,state,body FROM business_partitions WHERE reference=? ORDER BY version DESC LIMIT 1").get(request.reference):undefined;
      if((prior?.version??0)!==request.expectedVersion || prior?.state==="released")throw Error("Partition version changed.");
      if(prior){
        const previous=JSON.parse(prior.body) as Plan;
        if(previous.businessId!==businessId||previous.managerId!==managerId)
          throw Error("Partition ownership changed.");
      }
      const committed=db.prepare<[string],{total:number}>(
        "SELECT COALESCE(SUM(ceiling),0) total FROM business_partition_attempts WHERE reference=?").get(request.reference)!.total;
      if(committed+caps.reduce((a,b)=>a+b,0)>request.budgetNanos)throw Error("Shared budget exhausted.");
      const plan:Plan={reference:request.reference,version:request.expectedVersion+1,businessId,managerId,
        sourceRevision:revision,assemblerId:request.assemblerId,releaseOwnerId:request.releaseOwnerId,
        budgetNanos:request.budgetNanos,transformation:"csv-cleanup",coverage:{start:0,end:units.at(-1)!.end},
        ordering:"source-first-seen",qualityChecks:["coverage","header","deduplication","formula-escaping","serial-equivalence"],
        ranges:request.ranges.map(({id,start,end,output,dependsOn})=>({id,start,end,output,dependsOn}))};
      db.prepare("UPDATE business_partitions SET state='superseded' WHERE reference=? AND state!='superseded'").run(request.reference);
      db.prepare("INSERT INTO business_partitions VALUES(?,?,?,'working',NULL,NULL)").run(plan.reference,plan.version,JSON.stringify(plan));
      request.ranges.forEach((r,i)=>db.prepare("INSERT INTO business_partition_attempts VALUES(?,?,?,1,?,?,NULL,NULL)")
        .run(plan.reference,plan.version,r.id,r.agentId,caps[i]));
      event(db,plan,now,"planned",revision);
      return plan;
    });
  });
}

function latestAttempts(plan:Plan){
  const all=read(db=>attempts(db,plan));
  return plan.ranges.map(r=>{
    const attempt=all.filter(a=>a.unitId===r.id).at(-1);
    if(!attempt)throw Error("Missing unit attempt.");
    return attempt;
  });
}
function workSubject(plan:Plan,a:Attempt){
  return {kind:"partition-unit",id:plan.reference+"-v"+plan.version+"-"+a.unitId+"-a"+a.number};
}
function checkScope(plan:Plan,now=Date.now()){
  if(!commercialAcceptedOrderReferences(plan.businessId,plan.managerId,now).includes(plan.reference))
    throw Error("Order attribution requires review.");
}
function checkSource(plan:Plan,revision:string){
  checkScope(plan);
  if(plan.sourceRevision!==revision)throw Error("Source revision changed. Create a new partition plan.");
}
function retireSuperseded(plan:Plan,now:number){
  const keys=read(db=>db.prepare<[string,number],{workKey:string}>(`
    SELECT workKey FROM business_partition_attempts
    WHERE reference=? AND version<? AND workKey IS NOT NULL`).all(plan.reference,plan.version));
  if(!keys.length)return;
  const claims=businessWorkClaims(plan.businessId);
  for(const {workKey} of keys){
    const claim=claims.find(c=>c.key===workKey);
    if(claim && claim.state!=="completed" && claim.state!=="withdrawn")
      withdrawBusinessWork(plan.managerId,claim,"Partition input superseded",now);
  }
}
function publish(plan:Plan,input:string,now:number){
  const units=planCsvPartitions(input,plan.ranges);
  for(const a of latestAttempts(plan)){
    if(a.workKey)continue;
    const unit=units.find(u=>u.id===a.unitId)!;
    const prompt="Clean this CSV segment. Return only the exact CSV, with every field double quoted, embedded quotes doubled, " +
      "field edges trimmed, formula-like cells escaped with a leading apostrophe, and duplicate rows removed in first-seen order. " +
      "Include the header. Do not contact anyone or perform external actions.\nCSV input:\n"+unit.source;
    if(prompt.length>4000)throw Error("Unit "+a.unitId+" exceeds the work input limit. Split it further.");
    const work=offerBusinessWork(plan.managerId,{businessId:plan.businessId,subject:workSubject(plan,a),
      action:"clean",revision:plan.sourceRevision,eligible:[a.agentId],prompt,dueAt:now});
    write(db=>{
      const current=active(db,plan.reference).plan;
      if(current.version!==plan.version)throw Error("Partition plan changed.");
      db.prepare("UPDATE business_partition_attempts SET workKey=? WHERE reference=? AND version=? AND unitId=? AND number=? AND (workKey IS NULL OR workKey=?)")
        .run(work.key,plan.reference,plan.version,a.unitId,a.number,work.key);
    });
  }
}

function jobEvidence(plan:Plan,a:Attempt){
  const work=businessWorkClaims(plan.businessId).find(w=>w.key===a.workKey);
  if(!work?.jobId||work.claimant!==a.agentId)return {work,job:undefined,usage:[]};
  return withCommercialJobs(a.agentId,(jobs,db)=>({
    work,job:jobs.get(work.jobId!),usage:jobAttempts(db,work.jobId!),
  }),true);
}
function canonicalCsv(content:string){
  const lines=content.replace(/\r\n/g,"\n");
  return (lines.endsWith("\n")?lines:lines+"\n").replace(/\n/g,"\r\n");
}
function verifiedPart(plan:Plan,a:Attempt,source:string){
  const {work,job,usage}=jobEvidence(plan,a);
  if(work?.state!=="completed"||job?.state!=="succeeded"||!job.output||work.output!==job.output ||
     usage.length!==1||usage[0].provider!=="openai"||usage[0].status!=="actual"||
     usage[0].answered!==1||usage[0].costNanos===null||!Number.isSafeInteger(usage[0].costNanos)||
     usage[0].costNanos<0||usage[0].costNanos>a.ceiling)
    throw Error("Unit "+a.unitId+" lacks verified Job and cost evidence. Review or retry this unit.");
  const content=canonicalCsv(job.output);
  if(content!==fulfilService("csv-cleanup",source).content){
    recordBusinessWorkQualityFailure(plan.managerId,work,"CSV output failed validation for "+a.unitId,Date.now());
    throw Error("Unit "+a.unitId+" has invalid output. Retry this unit.");
  }
  return {id:a.unitId,content,hash:digest(content),jobId:job.id,cost:usage[0].costNanos};
}
function recordUnitEvidence(plan:Plan,input:string,now:number){
  const units=planCsvPartitions(input,plan.ranges);
  for(const a of latestAttempts(plan)){
    try{
      const part=verifiedPart(plan,a,units.find(u=>u.id===a.unitId)!.source);
      if(a.verifiedHash && a.verifiedHash!==part.hash)throw Error("Verified unit changed.");
      write(db=>{
        if(active(db,plan.reference).plan.version!==plan.version)return;
        const changed=db.prepare("UPDATE business_partition_attempts SET verifiedHash=? WHERE reference=? AND version=? AND unitId=? AND number=? AND verifiedHash IS NULL")
          .run(part.hash,plan.reference,plan.version,a.unitId,a.number).changes;
        if(changed)event(db,plan,now,"verified",a.unitId+" "+part.jobId+" "+part.hash+" "+part.cost);
      });
    }catch{
      const {job}=jobEvidence(plan,a);
      if(job?.state==="failed" || job?.state==="succeeded"){
        const evidence=a.unitId+" "+job.id+" requires review";
        write(db=>{
          if(!db.prepare("SELECT 1 FROM business_partition_events WHERE reference=? AND version=? AND event='repair-required' AND evidence=?")
            .get(plan.reference,plan.version,evidence))event(db,plan,now,"repair-required",evidence);
        });
      }
    }
  }
}
function verifiedParts(plan:Plan,input:string):Part[]{
  const units=planCsvPartitions(input,plan.ranges);
  return latestAttempts(plan).map(a=>{
    const part=verifiedPart(plan,a,units.find(u=>u.id===a.unitId)!.source);
    if(a.verifiedHash && a.verifiedHash!==part.hash)throw Error("Verified unit changed.");
    return {id:part.id,content:part.content};
  });
}

export function assembleBusinessPartition(actorId:string,reference:string,now:number){
  requireTime(now);
  const saved=read(db=>active(db,reference)),plan=saved.plan;
  if(actorId!==plan.assemblerId||!businessWorkMember(plan.businessId,actorId))throw Error("Assigned assembler required.");
  return withSource(reference,(input,revision)=>{
    checkSource(plan,revision);
    recordUnitEvidence(plan,input,now);
    const output=assembleCsvPartitions(input,plan.ranges,verifiedParts(plan,input));
    const body=JSON.stringify(output),hash=digest(body);
    return write(db=>{
      const current=active(db,reference);
      if(current.plan.version!==plan.version)throw Error("Partition plan changed.");
      if(current.assembly!==null){
        if(current.assembly!==body||current.assemblyHash!==hash)throw Error("Stored assembly differs. Review the plan.");
        return output;
      }
      db.prepare("UPDATE business_partitions SET state='assembled',assembly=?,assemblyHash=? WHERE reference=? AND version=?")
        .run(body,hash,reference,plan.version);
      event(db,plan,now,"assembled",hash);
      return output;
    });
  });
}

export function releaseBusinessPartition(actorId:string,reference:string,now:number){
  requireTime(now);
  const saved=read(db=>active(db,reference)),plan=saved.plan;
  if(actorId!==plan.releaseOwnerId||!businessWorkMember(plan.businessId,actorId))throw Error("Assigned release owner required.");
  const receipt="partition-release-"+digest(reference);
  checkScope(plan,now);
  const result=paidResult(reference,(db,row)=>{
    preflight(db,row);
    checkSource(plan,sourceRevision(db,row));
    const current=read(store=>active(store,reference));
    if(current.plan.version!==plan.version||!current.assembly||digest(current.assembly)!==current.assemblyHash)
      throw Error("Verified assembly required.");
    const output=assembleCsvPartitions(row.input,plan.ranges,verifiedParts(plan,row.input));
    if(JSON.stringify(output)!==current.assembly||!verifyService(row.serviceId,row.input,output))
      throw Error("Assembly requires repair.");
    db.exec(`CREATE TABLE IF NOT EXISTS business_partition_releases(
      reference TEXT PRIMARY KEY,receipt TEXT NOT NULL UNIQUE,version INTEGER NOT NULL,
      sourceRevision TEXT NOT NULL,outputHash TEXT NOT NULL,at INTEGER NOT NULL)`);
    const prior=db.prepare<[string],{receipt:string;version:number;sourceRevision:string;outputHash:string}>(
      "SELECT * FROM business_partition_releases WHERE reference=?").get(reference);
    const hash=digest(current.assembly);
    if(prior){
      if(prior.receipt!==receipt||prior.version!==plan.version||prior.sourceRevision!==plan.sourceRevision||
         prior.outputHash!==hash||row.output!==current.assembly)throw Error("Release evidence changed.");
      verifiedOutput(db,row);
      return {receipt,hash};
    }
    if(row.output!==null||row.review)throw Error("Order already fulfilled or requires review.");
    db.prepare("UPDATE service_orders SET output=?,checksum=? WHERE reference=?").run(current.assembly,hash,reference);
    db.prepare("INSERT INTO business_partition_releases VALUES(?,?,?,?,?,?)")
      .run(reference,receipt,plan.version,plan.sourceRevision,hash,now);
    return {receipt,hash};
  });
  write(db=>{
    const current=active(db,reference);
    if(current.plan.version!==plan.version)throw Error("Partition plan changed.");
    if(current.state!=="released"){
      db.prepare("UPDATE business_partitions SET state='released' WHERE reference=? AND version=?").run(reference,plan.version);
      event(db,plan,now,"released",result.receipt);
    }
  });
  return result;
}

export function retryBusinessPartitionUnit(managerId:string,reference:string,unitId:string,now:number){
  requireTime(now);
  const saved=read(db=>active(db,reference)),plan=saved.plan;
  manager(plan.businessId,managerId);
  if(managerId!==plan.managerId||saved.state!=="working")throw Error("Active Manager review required.");
  return withSource(reference,(input,revision)=>{
    checkSource(plan,revision);
    const unit=planCsvPartitions(input,plan.ranges).find(r=>r.id===unitId);
    const a=latestAttempts(plan).find(a=>a.unitId===unitId);
    if(!unit||!a)throw Error("Unknown unit.");
    const {work,job}=jobEvidence(plan,a);
    if(!work||!job||!["failed","succeeded"].includes(job.state) ||
       job.state==="succeeded" && job.output!==null && canonicalCsv(job.output)===fulfilService("csv-cleanup",unit.source).content)
      throw Error("A failed or unverified terminal Job is required.");
    const cap=ceiling(plan.businessId,a.agentId);
    const enough=read(db=>db.prepare<[string],{total:number}>(
      "SELECT COALESCE(SUM(ceiling),0) total FROM business_partition_attempts WHERE reference=?").get(reference)!.total+cap<=plan.budgetNanos);
    if(!enough)throw Error("Shared budget exhausted.");
    if(work.state!=="completed"&&work.state!=="withdrawn")
      withdrawBusinessWork(managerId,work,"Terminal unit Job reviewed for retry",now);
    write(db=>{
      const current=active(db,reference);
      if(current.plan.version!==plan.version||current.state!=="working"||
         attempts(db,plan).filter(x=>x.unitId===unitId).at(-1)?.number!==a.number)
        throw Error("Unit changed.");
      const total=db.prepare<[string],{total:number}>(
        "SELECT COALESCE(SUM(ceiling),0) total FROM business_partition_attempts WHERE reference=?").get(reference)!.total;
      if(total+cap>plan.budgetNanos)throw Error("Shared budget exhausted.");
      db.prepare("INSERT INTO business_partition_attempts VALUES(?,?,?,?,?,?,NULL,NULL)")
        .run(reference,plan.version,unitId,a.number+1,a.agentId,cap);
      event(db,plan,now,"retry",unitId+" attempt "+(a.number+1));
    });
  });
}

export function partitionJobPolicy(agentId:string,jobId:string):"ordinary"|"partition"{
  if(!jobId.startsWith("commercial-work-")||!existsSync(join(fleetDirectory(),"commercial-operation.db")))return "ordinary";
  return read(db=>{
    if(!has(db,"business_work"))return "ordinary";
    const row=db.prepare<[string,string],{kind:string}>(
      "SELECT kind FROM business_work WHERE claimant=? AND jobId=?").get(agentId,jobId);
    return row?.kind==="partition-unit"?"partition":"ordinary";
  });
}
export function partitionJobAllowed(agentId:string,jobId:string){
  if(partitionJobPolicy(agentId,jobId)==="ordinary")return true;
  try{
    const match=read(db=>{
      const row=db.prepare<[string,string],{reference:string;version:number;unitId:string;number:number}>(`
        SELECT a.* FROM business_partition_attempts a JOIN business_work w ON w.key=a.workKey
        WHERE w.claimant=? AND w.jobId=? AND a.agentId=w.claimant`).get(agentId,jobId);
      if(!row)return;
      const current=active(db,row.reference);
      if(current.state!=="working"||current.plan.version!==row.version ||
        attempts(db,current.plan).filter(a=>a.unitId===row.unitId).at(-1)?.number!==row.number)return;
      const total=db.prepare<[string],{total:number}>(
        "SELECT COALESCE(SUM(ceiling),0) total FROM business_partition_attempts WHERE reference=?").get(row.reference)!.total;
      if(total>current.plan.budgetNanos)return;
      return current.plan;
    });
    if(!match)return false;
    checkScope(match);
    return withSource(match.reference,(_input,revision,output)=>revision===match.sourceRevision && output===null);
  }catch{return false;}
}

export function advanceBusinessPartitions(now:number){
  requireTime(now);
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  const plans=read(db=>!has(db,"business_partitions")?[]:db.prepare<[],StoredPlan>(
    "SELECT * FROM business_partitions WHERE state IN ('working','assembled')").all().map(r=>JSON.parse(r.body) as Plan));
  for(const plan of plans){
    try{
      manager(plan.businessId,plan.managerId);
      retireSuperseded(plan,now);
      withSource(plan.reference,(input,revision,output)=>{
        checkSource(plan,revision);
        if(output!==null)return;
        publish(plan,input,now);
        recordUnitEvidence(plan,input,now);
      });
      assembleBusinessPartition(plan.assemblerId,plan.reference,now);
      releaseBusinessPartition(plan.releaseOwnerId,plan.reference,now);
    }catch{
      // Pending or invalid units remain private until their evidence is repaired.
    }
  }
}

export function readBusinessPartition(actorId:string,reference:string){
  const saved=read(db=>active(db,reference)),plan=saved.plan;
  if(!businessWorkMember(plan.businessId,actorId,true))throw Error("Current Business Manager required.");
  const all=read(db=>attempts(db,plan));
  const work=businessWorkClaims(plan.businessId);
  const units=all.map(a=>{
    const claim=work.find(w=>w.key===a.workKey);
    let costNanos:number|null=null,jobState:string|null=null;
    if(claim?.jobId && claim.claimant===a.agentId){
      try{
        withCommercialJobs(a.agentId,(jobs,db)=>{
          jobState=jobs.get(claim.jobId!)?.state??null;
          const usage=jobAttempts(db,claim.jobId!);
          costNanos=usage.length && usage.every(u=>u.status==="actual"&&u.costNanos!==null)
            ? usage.reduce((sum,u)=>sum+u.costNanos!,0):null;
        },true);
      }catch{}
    }
    return {...a,claimant:claim?.claimant??null,jobId:claim?.jobId??null,state:claim?.state??"unpublished",jobState,costNanos};
  });
  const events=read(db=>db.prepare<[string],{version:number;at:number;event:string;evidence:string}>(
    "SELECT version,at,event,evidence FROM business_partition_events WHERE reference=? ORDER BY sequence").all(reference));
  return {plan,state:saved.state,assemblyHash:saved.assemblyHash,units,events,
    reservedNanos:all.reduce((sum,a)=>sum+a.ceiling,0),
    knownCostNanos:units.reduce((sum,u)=>sum+(u.costNanos??0),0),
    unconfirmedCosts:units.filter(u=>u.jobId && u.costNanos===null).length};
}
