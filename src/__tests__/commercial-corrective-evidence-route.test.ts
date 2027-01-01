import {afterEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createDashboardServer} from "../dashboard/server.js";
import {operationStore} from "../commerce/commercial-mandate.js";
import {selectCorrectiveExperiment} from "../commerce/commercial-corrective-experiment.js";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));

let home:string|undefined;
let server:ReturnType<typeof createDashboardServer>|undefined;
afterEach(async()=>{
  if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
  server=undefined;
  vi.unstubAllEnvs();
  if(home)rmSync(home,{recursive:true,force:true});
  home=undefined;
});

it("records exact correction evidence through the local Owner API",async()=>{
  home=mkdtempSync(join(tmpdir(),"corrective-evidence-route-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const correction=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"message",
    market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
    baselineExposure:10,baselineResponse:1,baselineBuyerIds:Array.from({length:10},(_,i)=>"buyer-"+i),
    actualCostCents:null,costCapCents:150,baselineStartedAt:800,baselineEndsAt:1000,baselineWindowVerified:true,
    actualEffortMinutes:null,at:1000,feedbackWindowMs:100});
  operationStore(true,db=>{
    db.exec("CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT,PRIMARY KEY(businessId,day))");
    db.prepare("INSERT INTO commercial_experiments VALUES(?,?,?)").run("b1","2026-12-31",JSON.stringify({businessId:"b1",corrective:correction}));
  });
  server=createDashboardServer();
  await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
  const address=server.address();
  if(!address || typeof address==="string")throw Error("Local dashboard did not open.");
  const origin="http://127.0.0.1:"+address.port;
  const post=(body:unknown,requestOrigin=origin)=>fetch(origin+"/api/commercial-operation/corrective-evidence",{
    method:"POST",headers:{"content-type":"application/json",origin:requestOrigin},body:JSON.stringify(body)});
  const evidence={businessId:"b1",trialId:41,correctionId:correction.id,kind:"effort",sourceId:"fixture-work-log-1",
    occurredAt:1050,minutes:17,evidence:"Owner verified the preparation work log.",complete:true};
  expect((await post(evidence,"https://example.invalid")).status).toBe(403);
  const response=await post(evidence);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({effortMinutes:null,effortComplete:false,effortRecords:1});
  const attestation=await post({...evidence,action:"attest"});
  expect(attestation.status).toBe(200);
  expect(await attestation.json()).toMatchObject({effortMinutes:17,effortComplete:true,effortRecords:1});
});
