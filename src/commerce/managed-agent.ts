import {createHash} from "node:crypto";
import {existsSync,lstatSync} from "node:fs";
import {join} from "node:path";
import Database from "better-sqlite3";
import {agentDirectory,fleetDirectory,isAgentId} from "../fleet-paths.js";
import {createManagedConfiguredAgent,loadAgent,stateFile} from "../local-config.js";
import {approvedModelSpending} from "../inference/approved-model-spending.js";
import {businessStackCatalogue,bindBusinessStackRole} from "../skills/business-stack.js";
import {operationStore} from "./commercial-store.js";
import {enrollManagedBudgetInTransaction,releaseUnusedManagedAllocationInTransaction,withManagedFunding} from "./managed-budget.js";
import {businessWorkMember} from "./team-dispatch.js";
import {withFleetLock} from "../dispatch-lock.js";

export type ManagedIntent={
  id:string;businessId:string;managerId:string;managerGeneration:number;role:string;revision:string;
  maximumCostNanos:number;reviewCondition:string;origin:{kind:"hire"|"clone";id:string;revision:string}
};
export type ManagedAgent=ManagedIntent & {state:"provisioning"|"blocked"|"active"|"cancelled"|"retired";reason:string|null;createdAt:number};
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
export function managedAgentId(originId:string){return "peer-"+hash(originId).slice(0,24);}
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS managed_agents(
    id TEXT PRIMARY KEY,origin TEXT NOT NULL UNIQUE,body TEXT NOT NULL,state TEXT NOT NULL,
    reason TEXT,createdAt INTEGER NOT NULL);`);
}
function decode(row:{body:string;state:ManagedAgent["state"];reason:string|null;createdAt:number}):ManagedAgent{
  return {...JSON.parse(row.body),state:row.state,reason:row.reason,createdAt:row.createdAt};
}
export function managedAgents():ManagedAgent[]{
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return [];
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_agents'").get())return [];
    return (db.prepare("SELECT * FROM managed_agents ORDER BY createdAt,id").all() as Parameters<typeof decode>[0][]).map(decode);
  });
}
export function managedAgent(id:string){return managedAgents().find(a=>a.id===id);}
function status(id:string,state:ManagedAgent["state"],reason:string|null){
  operationStore(true,db=>db.prepare("UPDATE managed_agents SET state=?,reason=? WHERE id=?").run(state,reason,id));
}
function instructionsFor(role:string){
  return "Perform only the assigned private "+role+" review for your reporting Manager. Use the approved Business Stack procedures. Do not contact anyone, purchase, publish or change external systems.";
}
export function managedIdentityConfirmed(intent:ManagedIntent){
  const dir=agentDirectory(intent.id);
  if(!lstatSync(dir,{throwIfNoEntry:false}))return false;
  try{
    const config=loadAgent(dir);
    const db=new Database(stateFile(dir),{readonly:true,fileMustExist:true});
    try{
      return config.name===intent.role && config.instructions===instructionsFor(intent.role) && config.providerMode==="openai" &&
        config.proposalJobId==="managed-"+hash(intent.origin).slice(0,32) &&
        config.monthlyLimitNanos===intent.maximumCostNanos &&
        db.prepare("SELECT value FROM identity WHERE key='archipelago_id'").pluck().get()===intent.id;
    }finally{db.close();}
  }catch{return false;}
}

// The caller supplies a fresh domain authorization check. It is repeated after
// the durable intent and reservation, immediately before publication and activation.
export async function provisionManagedAgent(intent:ManagedIntent,now:number,authorize:()=>boolean):Promise<ManagedAgent>{
  if(!isAgentId(intent.id)||intent.id!==managedAgentId(intent.origin.id)||
    !Number.isSafeInteger(now)||now<=0||!Number.isSafeInteger(intent.maximumCostNanos)||
    intent.maximumCostNanos<10_000_000||intent.maximumCostNanos%10_000_000!==0||
    !intent.reviewCondition.trim())throw Error("Invalid managed intent.");
  const item=businessStackCatalogue().roles.find(r=>r.role===intent.role&&r.revision===intent.revision&&r.status==="approved"&&!r.retired);
  if(!item)throw Error("Approved role revision required.");
  const result=await withFleetLock(fleetDirectory(),"worker-approval",async()=>{

    if(!authorize()||!businessWorkMember(intent.businessId,intent.managerId,true))throw Error("Current Manager authority required.");
    // A capability hire is shared by all reviews of that Business. Clones have
    // independent approved request identities and never participate in this match.
    const matching=intent.origin.kind==="hire" ? managedAgents().find(a=>
      a.origin.kind==="hire"&&a.state!=="cancelled"&&a.state!=="retired"&&a.businessId===intent.businessId&&a.role===intent.role) : undefined;
    let previousManager: string|undefined;
    if(matching){
      const changed=matching.managerId!==intent.managerId||matching.managerGeneration!==intent.managerGeneration;
      if(changed && matching.state==="active")throw Error("The current Manager must resolve the original hire.");
      if(changed){
        if(lstatSync(agentDirectory(matching.id),{throwIfNoEntry:false})&&!managedIdentityConfirmed(matching))
          throw Error("Publication needs owner resolution.");
        previousManager=matching.managerId;
        intent={...matching,managerId:intent.managerId,managerGeneration:intent.managerGeneration};
        const {state:_state,reason:_reason,createdAt:_createdAt,...body}=intent as ManagedAgent;
        intent=body;
      }else {
        const {state:_state,reason:_reason,createdAt:_createdAt,...body}=matching;
        intent=body;
      }
    }
    const old=managedAgent(intent.id);
    if(old && !previousManager && hash({...intent})!==hash(Object.fromEntries(Object.keys(intent).map(k=>[k,old[k as keyof ManagedIntent]]))))
      throw Error("Managed intent changed.");
    if(old?.state==="cancelled")throw Error("This hire was cancelled.");
    if(old?.state==="active" || old?.state==="retired")return old;
    try{
      const config=loadAgent(agentDirectory(intent.managerId));
      const policy=approvedModelSpending(config).monetary;
      if(policy?.provider!=="openai"||!policy.automatic||policy.budget.approvedPlanLimitNanos===undefined)
        throw Error("Manager has no approved business allowance.");
      const source=new Database(stateFile(agentDirectory(intent.managerId)),{fileMustExist:true,timeout:100});
      try{withManagedFunding(intent.managerId,policy.budget.approvedPlanLimitNanos!,now,()=>source.transaction(()=>operationStore(true,db=>{
        schema(db);
        db.transaction(()=>{
          db.prepare("INSERT OR IGNORE INTO managed_agents VALUES(?,?,?,'provisioning',NULL,?)")
            .run(intent.id,intent.origin.id,JSON.stringify(intent),now);
          if(previousManager){
            releaseUnusedManagedAllocationInTransaction(db,intent.id,previousManager);
            db.prepare("UPDATE managed_agents SET body=? WHERE id=?").run(JSON.stringify(intent),intent.id);
          }
          db.prepare("UPDATE managed_agents SET state='provisioning',reason=NULL WHERE id=?").run(intent.id);
          enrollManagedBudgetInTransaction(db,intent.managerId,intent.id,policy.budget.approvedPlanLimitNanos!,
            intent.maximumCostNanos,source);
        }).immediate();
      })).immediate());}
      finally{source.close();}
      if(!authorize()||!businessWorkMember(intent.businessId,intent.managerId,true))throw Error("Manager authority changed.");
      const dir=agentDirectory(intent.id);
      if(lstatSync(dir,{throwIfNoEntry:false})&&!managedIdentityConfirmed(intent))throw Error("Publication needs owner resolution.");
      if(!managedIdentityConfirmed(intent)){
        await createManagedConfiguredAgent({id:intent.id,name:intent.role,
          instructions:instructionsFor(intent.role),
          proposalJobId:"managed-"+hash(intent.origin).slice(0,32)},intent.maximumCostNanos);
      }
      if(!managedIdentityConfirmed(intent))throw Error("Publication could not be confirmed.");
      if(!authorize()||!businessWorkMember(intent.businessId,intent.managerId,true))throw Error("Manager authority changed.");
      bindBusinessStackRole(intent.businessId,intent.role,intent.id,intent.revision);
      status(intent.id,"active",null);
    }catch(error){
      operationStore(true,db=>{
        schema(db);
        db.prepare("INSERT OR IGNORE INTO managed_agents VALUES(?,?,?,'blocked',NULL,?)")
          .run(intent.id,intent.origin.id,JSON.stringify(intent),now);
      });
      status(intent.id,"blocked",error instanceof Error?error.message:"Provisioning unavailable.");
    }
    return managedAgent(intent.id)!;
  });
  if(!result)throw Error("Managed Agent provisioning is busy.");
  return result;
}

// A missing publication under the fleet lock confirms the allocation was
// unused. An existing directory needs reconciliation, even when incomplete.
export async function cancelUnusedManagedHire(id:string,businessId:string,managerId:string,authorize:()=>boolean){
  const result=await withFleetLock(fleetDirectory(),"worker-approval",async()=>{
    if(!authorize()||!businessWorkMember(businessId,managerId,true))throw Error("Current Manager authority required.");
    const hire=managedAgent(id);
    if(!hire||hire.businessId!==businessId||hire.origin.kind!=="hire"||(hire.state==="active"||hire.state==="retired"))
      throw Error("Pending hire required.");
    if(hire.state==="cancelled")return true;
    if(lstatSync(agentDirectory(id),{throwIfNoEntry:false}))throw Error("Publication needs owner resolution.");
    operationStore(true,db=>db.transaction(()=>{
      releaseUnusedManagedAllocationInTransaction(db,id,hire.managerId);
      db.prepare("UPDATE managed_agents SET state='cancelled',reason=? WHERE id=?")
        .run("Need withdrawn before publication. Unused allocation released.",id);
    }).immediate());
    return true;
  });
  return result??false;
}

export function managedReportingCurrent(intent:ManagedIntent){
  return operationStore(false,db=>!!db.prepare(
    "SELECT 1 FROM ventures WHERE id=? AND managerId=? AND generation=? AND state!='retired'")
    .get(intent.businessId,intent.managerId,intent.managerGeneration));
}

// Reconcile only the current Manager's Business. Allocations remain held for
// blocked publications until their outcome is confirmed.
export function managedHireReconciliation(businessId:string,managerId:string){
  if(!operationStore(false,db=>!!db.prepare(
    "SELECT 1 FROM ventures WHERE id=? AND managerId=? AND state!='retired'").get(businessId,managerId)))
    throw Error("Current Manager scope required.");
  const hires=managedAgents().filter(a=>a.businessId===businessId&&a.origin.kind==="hire");
  const allocations=operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_allocations'").get())return new Map<string,number>();
    return new Map((db.prepare("SELECT agent,ceiling FROM managed_allocations").all() as
      {agent:string;ceiling:number}[]).map(a=>[a.agent,a.ceiling]));
  });
  return {intents:hires.length,confirmed:hires.filter(a=>a.state==="active").length,
    reservedNanos:hires.reduce((sum,a)=>sum+(allocations.get(a.id)??0),0),
    unresolved:hires.filter(a=>a.state==="blocked"||a.state==="provisioning").map(a=>({id:a.id,role:a.role,state:a.state,
      reason:a.reason,requestedNanos:a.maximumCostNanos,reservedNanos:allocations.get(a.id)??0}))};
}
