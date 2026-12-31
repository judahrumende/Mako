import {afterEach,expect,it,vi} from "vitest";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import Database from "better-sqlite3";
import {createConfiguredAgent,stateFile} from "../local-config.js";
import {withFinance,withFinanceDatabase} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {recordProposalCapacity,initializeProposal,latestProposal} from "../commerce/service-proposals.js";
import {serviceQuoteSchema,serviceQuote} from "../commerce/service-quotes.js";
import {issueServiceOrder,confirmServicePayment,fulfilServiceOrders,serviceInvoice,downloadServiceOrder,reverseServicePayment} from "../commerce/service-orders.js";
import {createBusinessPartition,advanceBusinessPartitions,assembleBusinessPartition,releaseBusinessPartition,
  readBusinessPartition,retryBusinessPartitionUnit,partitionJobAllowed} from "../commerce/business-partitions.js";
import {dispatchBusinessWork,businessWorkClaims} from "../commerce/work-claims.js";
import {qualifyBusinessWork} from "./helpers/qualified-business-work.js";
import {work} from "../agent/worker.js";
import * as loop from "../agent/local-loop.js";
import * as mandate from "../commerce/commercial-mandate.js";
import {InferenceStop} from "../inference/client.js";
import {fulfilService} from "../commerce/service-catalog.js";

import * as funnel from "../commerce/commercial-funnel.js";
import * as growth from "../commerce/growth-service.js";
import * as openai from "../inference/openai-session.js";
let scope={reference:""};
const business="method-9-plan-1-v1";
const input="name,value\n A ,1\nB,2\nA,1\n=SUM,3\nC,4";
const ranges=[
  {id:"first",start:0,end:2,output:"first",dependsOn:[],agentId:"mira"},
  {id:"second",start:2,end:5,output:"second",dependsOn:[],agentId:"lee"},
];
function qualifyPartitionWork(){
  for(const work of businessWorkClaims(business))for(const agentId of work.eligible)qualifyBusinessWork(agentId,work);
}
let home:string;
afterEach(()=>{
  vi.restoreAllMocks();vi.unstubAllEnvs();
  if(home)rmSync(home,{recursive:true,force:true});
});
async function fleet(){
  vi.spyOn(mandate,"commercialEnabled").mockReturnValue(true);
  vi.spyOn(funnel,"commercialAcceptedOrderReferences").mockImplementation(()=>[scope.reference]);
  vi.spyOn(growth,"growthWorkerActive").mockReturnValue(true);
  vi.spyOn(openai,"openAiStatus").mockReturnValue({connected:true} as ReturnType<typeof openai.openAiStatus>);
  home=mkdtempSync(join(tmpdir(),"partition-fleet-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const assignment={method:9,plan:1,revision:"v1",procedure:"Check exceptions",lessons:[],workerCapUsdCents:100};
  for(const id of ["chief-of-staff","mira","lee"]){
    const assigned=id!=="chief-of-staff",jobId="approved-"+id;
    const dir=await createConfiguredAgent({id,name:id,instructions:"Check approved inputs.",openRouterKey:"fixture",
      ...(assigned?{businessAssignment:assignment,proposalJobId:jobId}:{})});
    const file=join(dir,"agent.json"),config=JSON.parse(readFileSync(file,"utf8"));
    writeFileSync(file,JSON.stringify({...config,providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    if(assigned)withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const request={id,name:id,instructions:"Check approved inputs.",provider:"openai",approval:{jobId,fingerprint:"abc",lessonIds:[],method:9,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(jobId,id,JSON.stringify(request),JSON.stringify(assignment),id,id==="mira"?1:2);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(jobId,id,id);
    });
  }
}
function order(){
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withFinance(f=>{
    f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
  });
  recordProposalCapacity({serviceId:"csv-cleanup",minutes:20,hourlyCents:6000,otherCents:200,
    availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,evidence:"Measured fixture",approved:true});
  withSales(db=>db.transaction(()=>{
    demandStore(db);serviceQuoteSchema(db);
    const now=Date.now(),expires=now+3600000,quote=serviceQuote("csv-cleanup",expires);
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId) VALUES (2,'test','AU','inbound',?,60,1,'csv-cleanup')").run(now-9000);
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt) VALUES ('buyer','test','https://example.invalid','evidence',?,'qualified','buyer@example.invalid',?)").run(now-9000,now-8000);
    db.prepare("INSERT INTO demand_parallel_leads VALUES ('buyer',2)").run();
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,kind) VALUES ('draft','buyer',?,?,'draft',?,'quote')").run(quote.subject,quote.body,now-7000);
    db.prepare("INSERT INTO service_quotes VALUES ('draft',2,'csv-cleanup',?,?)").run(quote.priceCents,expires);
    initializeProposal(db,"draft","buyer",2,"csv-cleanup",expires);
  })());
  withSales(db=>db.transaction(()=>{
    const p=latestProposal(db,"draft")!;
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='draft'").run(Date.now()-3000);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid',?,?)").run(p.acceptance,Date.now()-1000);
  })());
  const reference=issueServiceOrder({leadId:"buyer",replyId:"reply",experimentId:2,serviceId:"csv-cleanup",
    input,approved:true,inputApproved:true}).reference;
  confirmServicePayment({reference,statementId:"fixture",amountAud:"49.00",approved:true,
    date:new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now())});
  scope.reference=reference;
  return reference;
}

it("runs, repairs and releases a paid parent once through the Agent queue",async()=>{
  const now=Date.now();
  vi.spyOn(Date,"now").mockReturnValue(now);
  await fleet();
  const reference=order();
  const request={reference,businessId:business,expectedVersion:0,assemblerId:"mira",releaseOwnerId:"mira",
    budgetNanos:30_000_000,ranges};
  expect(()=>createBusinessPartition("lee",request,now)).toThrow();
  expect(()=>createBusinessPartition("mira",{...request,budgetNanos:19_000_000},now)).toThrow(/budget/i);
  createBusinessPartition("mira",request,now);
  expect(fulfilServiceOrders()).toBe(0);
  advanceBusinessPartitions(now);
  qualifyPartitionWork();
  const first=dispatchBusinessWork(business,"mira",now)!;
  const second=dispatchBusinessWork(business,"lee",now)!;
  expect(first.subject.kind).toBe("partition-unit");
  expect(second.subject.kind).toBe("partition-unit");
  expect(partitionJobAllowed("lee",second.jobId)).toBe(true);
  let fail=true;
  vi.spyOn(loop,"runTextDraft").mockImplementation(async options=>{
    const source=options.prompt.split("CSV input:\n")[1];
    if(source.startsWith("name,value\n A")&&fail)throw new InferenceStop("limit","Fixture unit failed.");
    const agent=source.startsWith("name,value\n A")?"mira":"lee";
    const db=new Database(stateFile(join(home,"agents",agent)));
    try{
      const job=db.prepare<[],{id:string}>("SELECT id FROM agent_jobs WHERE state='running'").get()!;
      db.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,provider,model,status,
        cost_nanos,reserved_cost_nanos,answered) VALUES(?,?,?,?,?,?,'actual',?,?,1)`)
        .run("usage-"+job.id,new Date(now).toISOString(),job.id,"agent_turn","openai","fixture",1234,10000000);
    }finally{db.close();}
    options.saveProgress({kind:"done",output:fulfilService("csv-cleanup",source).content.replaceAll("\r\n","\n").trimEnd(),messages:[]});
  });
  expect(await work("lee",true)).toMatchObject({state:"succeeded",jobId:second.jobId});
  expect(await work("mira",true)).toMatchObject({state:"failed",jobId:first.jobId});
  expect(()=>assembleBusinessPartition("mira",reference,now)).toThrow();
  expect(()=>downloadServiceOrder(serviceInvoice(reference).token)).toThrow();
  advanceBusinessPartitions(now);
  expect(readBusinessPartition("mira",reference).units.find(u=>u.unitId==="second")?.verifiedHash).toBeTruthy();
  retryBusinessPartitionUnit("mira",reference,"first",now);
  fail=false;
  advanceBusinessPartitions(now);
  const retry=dispatchBusinessWork(business,"mira",now)!;
  expect(retry.jobId).not.toBe(first.jobId);
  expect(await work("mira",true)).toMatchObject({state:"succeeded",jobId:retry.jobId});
  expect(()=>retryBusinessPartitionUnit("mira",reference,"second",now)).toThrow();
  const output=assembleBusinessPartition("mira",reference,now);
  expect(output.content).toBe('"name","value"\r\n"A","1"\r\n"B","2"\r\n"\'=SUM","3"\r\n"C","4"\r\n');
  expect(()=>releaseBusinessPartition("lee",reference,now)).toThrow();
  expect(assembleBusinessPartition("mira",reference,now)).toEqual(output);
  const receipt=releaseBusinessPartition("mira",reference,now);
  expect(releaseBusinessPartition("mira",reference,now)).toEqual(receipt);
  advanceBusinessPartitions(now);
  expect(downloadServiceOrder(serviceInvoice(reference).token).file).toEqual(output);
  const evidence=readBusinessPartition("mira",reference);
  expect(evidence.state).toBe("released");
  expect(evidence.units).toHaveLength(3);
  expect(evidence.units.filter(u=>u.state==="completed")).toHaveLength(2);
  expect(evidence.events.map(e=>e.event)).toEqual(["planned","repair-required","verified","retry","verified","assembled","released"]);
  expect(evidence.units.filter(u=>u.costNanos!==null).map(u=>u.costNanos)).toEqual([1234,1234]);
},30000);

it("blocks release and execution after settlement reversal",async()=>{
  await fleet();
  const now=Date.now(),reference=order();
  createBusinessPartition("mira",{reference,businessId:business,expectedVersion:0,assemblerId:"mira",
    releaseOwnerId:"mira",budgetNanos:30_000_000,ranges},now);
  advanceBusinessPartitions(now);
  qualifyPartitionWork();
  const claim=dispatchBusinessWork(business,"mira",now)!;
  reverseServicePayment({reference,reason:"Fixture reversal",approved:true});
  expect(partitionJobAllowed("mira",claim.jobId)).toBe(false);
  expect(()=>releaseBusinessPartition("mira",reference,now)).toThrow();
  expect(fulfilServiceOrders()).toBe(0);
},30000);

it("rejects stale work after a new accepted source revision",async()=>{
  await fleet();
  const now=Date.now(),reference=order();
  const request={reference,businessId:business,expectedVersion:0,assemblerId:"mira",releaseOwnerId:"mira",
    budgetNanos:50_000_000,ranges};
  createBusinessPartition("mira",request,now);
  advanceBusinessPartitions(now);
  qualifyPartitionWork();
  const old=dispatchBusinessWork(business,"mira",now)!;
  const revised=input.replace("C,4","D,5");
  const fingerprint=(await import("node:crypto")).createHash("sha256").update(revised).digest("hex");
  withSales(db=>db.prepare("UPDATE service_orders SET input=?,fingerprint=? WHERE reference=?").run(revised,fingerprint,reference));
  expect(partitionJobAllowed("mira",old.jobId)).toBe(false);
  expect(()=>assembleBusinessPartition("mira",reference,now)).toThrow(/revision/i);
  createBusinessPartition("mira",{...request,expectedVersion:1},now);
  advanceBusinessPartitions(now);
  expect(partitionJobAllowed("mira",old.jobId)).toBe(false);
  expect(await work("mira",true)).toMatchObject({state:"failed",jobId:old.jobId});
  const next=dispatchBusinessWork(business,"mira",now);
  expect(next?.revision).not.toBe(old.revision);
  expect(readBusinessPartition("mira",reference).plan.version).toBe(2);
},30000);
