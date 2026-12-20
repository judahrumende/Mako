import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {createConfiguredAgent} from "../local-config.js";
import {growthAccounting} from "../growth-accounting.js";
import {growthCostFingerprint} from "../growth-cost-sources.js";
import {withFinanceDatabase} from "../manual-finance.js";
import {reconcileVentures,venturePage} from "../commerce/ventures.js";
import {reconcileBaselineTeams,baselineRoster} from "../commerce/baseline-roster.js";
import {provisionManagedAgent,managedAgentId,managedAgent} from "../commerce/managed-agent.js";
import {businessWorkMember,withCommercialJobs} from "../commerce/team-dispatch.js";
import {offerBusinessWork,dispatchBusinessWork} from "../commerce/work-claims.js";
import {managedCapacityAllowsAdmission,beginManagedDrain,readManagedDrain,proposeManagedRetirement,decideManagedRetirement,executeManagedRetirement,reconcileManagedDrains,proposeManagedHandover,acknowledgeManagedHandover} from "../commerce/managed-retirement.js";

vi.mock("../commerce/commercial-mandate.js",async orig=>({...await orig<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../inference/openai-session.js",async orig=>({...await orig<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true}),openAiKey:()=>"fixture"}));

vi.mock("../inference/chatgpt-session.js",async orig=>({...await orig<typeof import("../inference/chatgpt-session.js")>(),chatGptStatus:()=>({connected:true})}));

const week=7*86400000;
async function fleet(now:number){
  const home=mkdtempSync(join(tmpdir(),"managed-drain-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const assignment={method:9,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
  for(const id of ["chief-of-staff","retail"]){
    const proposal="approved-"+id;
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",
      ...(id==="retail"?{businessAssignment:assignment,proposalJobId:proposal}:{})});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],
      monthlyLimitNanos:1000000000,unattended:{maxRequestNanos:10000000}}));
    if(id==="retail")withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:proposal,fingerprint:"abc",lessonIds:[],method:9,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,1,NULL)").run(proposal,id,JSON.stringify(request),JSON.stringify(assignment),id);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,?,0,NULL,NULL)").run(proposal,id,id,160);
    });
  }
  withFinanceDatabase((db,f)=>{
    f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    growthAccounting(db).reconcile({evidence:"Fixture bank review",cashExpensesCents:0,laborCents:0,holdsCents:0,
      otherCommitmentsCents:0,reconciledAt:now,sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
  });
  reconcileVentures([{key:"method-9-plan-1-v1",name:"Retail",managerId:"retail",brief:"Stocked goods",
    startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Verified"}],now);
  const business=(venturePage().items as {id:string}[])[0].id;
  reconcileBaselineTeams(now);
  const peer=await provisionManagedAgent({id:managedAgentId("hire"),businessId:business,managerId:"retail",
    managerGeneration:1,role:"inventory-manager",revision:"business-stack-1",maximumCostNanos:10000000,
    reviewCondition:"Review demand",origin:{kind:"hire",id:"hire",revision:"r1"}},now,()=>true);
  expect(peer).toMatchObject({state:"active",reason:null});
  return {business,peer:peer.id,close:()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}};
}

it("drains a funded hire without removing baseline coverage and requires a sustained review",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    beginManagedDrain("retail",business,peer,now);
    expect(managedCapacityAllowsAdmission(business,peer)).toBe(false);
    expect(readManagedDrain("retail",business,peer)?.state).toBe("draining");
    offerBusinessWork("retail",{businessId:business,subject:{kind:"review",id:"one"},action:"review",
      revision:"r1",eligible:[peer],prompt:"Review stock",dueAt:now});
    expect(dispatchBusinessWork(business,peer,now)).toBeUndefined();
    expect(()=>proposeManagedRetirement("retail",business,peer,now+1)).toThrow();
    expect(()=>decideManagedRetirement("retail",business,peer,"retire",now+1)).toThrow();
    expect(baselineRoster(business)).toHaveLength(6);
    expect(businessWorkMember(business,peer)).toBe(true);
    expect(managedAgent(peer)?.state).toBe("active");
  }finally{close();}
},30000);

it("preserves a retained Agent and retires only after a sustained Chief review",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    const review=(start:number)=>{
      for(let day=1;day<=7;day++)reconcileManagedDrains(start+day*86400000);
      return start+week;
    };
    beginManagedDrain("retail",business,peer,now);
    const first=review(now);
    proposeManagedRetirement("retail",business,peer,first);
    expect(()=>decideManagedRetirement("retail",business,peer,"retire",first)).toThrow();
    expect(decideManagedRetirement("chief-of-staff",business,peer,"retain",first).state).toBe("retained");
    expect(managedCapacityAllowsAdmission(business,peer)).toBe(true);
    beginManagedDrain("retail",business,peer,first+1);
    const second=review(first+1);
    proposeManagedRetirement("retail",business,peer,second);
    decideManagedRetirement("chief-of-staff",business,peer,"retire",second);
    expect((await executeManagedRetirement("retail",business,peer,second)).state).toBe("retired");
    expect((await executeManagedRetirement("retail",business,peer,second+1)).state).toBe("retired");
    expect(managedAgent(peer)?.state).toBe("retired");
    expect(businessWorkMember(business,peer)).toBe(false);
    expect(baselineRoster(business)).toHaveLength(6);
  }finally{close();}
},30000);

it("transfers a ready customer case only after successor acknowledgement",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    const successor=await provisionManagedAgent({id:managedAgentId("successor"),businessId:business,managerId:"retail",
      managerGeneration:1,role:"inventory-manager",revision:"business-stack-1",maximumCostNanos:10000000,
      reviewCondition:"Review demand",origin:{kind:"hire",id:"successor",revision:"r1"}},now,()=>true);
    expect(successor.state).toBe("active");
    const subject={kind:"order",id:"order-1"};
    const work=offerBusinessWork("retail",{businessId:business,subject,action:"review",revision:"r1",
      eligible:[peer,successor.id],ownerId:peer,prompt:"Review order",dueAt:now});
    beginManagedDrain("retail",business,peer,now);
    const transfer=proposeManagedHandover("retail",business,peer,successor.id,subject,now);
    expect(dispatchBusinessWork(business,successor.id,now)).toBeUndefined();
    expect(()=>acknowledgeManagedHandover(peer,business,transfer,now)).toThrow();
    acknowledgeManagedHandover(successor.id,business,transfer,now);
    acknowledgeManagedHandover(successor.id,business,transfer,now);
    const claim=dispatchBusinessWork(business,successor.id,now)!;
    expect(claim).toMatchObject({key:work.key,effectId:work.effectId,claimant:successor.id});
    expect(dispatchBusinessWork(business,peer,now)).toBeUndefined();
  }finally{close();}
},30000);
