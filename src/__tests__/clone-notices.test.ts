import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {operationStore} from "../commerce/commercial-store.js";
import {staffingContext} from "../commerce/clone-notices.js";
import {assessWorkload} from "../commerce/workload-assessment.js";
import type {CloneRequest} from "../commerce/clone-requests.js";

it("shows same-Business workload evidence to the Manager and excludes another Manager's notices",()=>{
  const home=mkdtempSync(join(tmpdir(),"manager-workload-context-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const evidence=assessWorkload({businessId:"business-a",requesterId:"worker-a",role:"delivery",now:3000,
      units:[{id:"work-a",kind:"order",dueAt:28000,estimateMs:1000,independent:true,blocker:null,arrivedAt:1000}],
      capacity:[{businessId:"business-a",agentId:"worker-a",role:"delivery",start:3000,end:28000,
        unavailable:[],commitments:[{start:4000,end:8000}],observedAt:3000,source:"Scoped queue",kind:"active"}],
      observations:[{kind:"order",durationMs:1000,finishedAt:2000}]});
    const request=(id:string,businessId:string,managerId:string):CloneRequest=>({id,businessId,role:"delivery",
      requesterId:"worker-a",originalManagerId:managerId,managerId,revision:evidence.revision,evidence,
      contributors:["worker-a"],state:"requested",createdAt:1000,updatedAt:1000,reviewAt:28000,
      expectedGain:{milliseconds:1,units:1},maximumCostNanos:null,costUncertainty:null,reason:evidence.reason});
    operationStore(true,db=>{
      db.exec(`CREATE TABLE ventures(id TEXT PRIMARY KEY,key TEXT,managerId TEXT,state TEXT);
        CREATE TABLE clone_requests(id TEXT PRIMARY KEY,business TEXT,role TEXT,material TEXT,state TEXT,body TEXT);
        CREATE TABLE clone_request_events(seq INTEGER PRIMARY KEY,request TEXT,at INTEGER,state TEXT,body TEXT);`);
      db.prepare("INSERT INTO ventures VALUES('business-a','a-key','manager-a','active'),('business-b','b-key','manager-b','active')").run();
      for(const r of [request("same-business","business-a","manager-a"),request("wrong-manager","business-a","manager-b"),request("other-business","business-b","manager-b")]){
        db.prepare("INSERT INTO clone_requests VALUES(?,?,?,?,?,?)").run(r.id,r.businessId,r.role,"evidence",r.state,JSON.stringify(r));
        db.prepare("INSERT INTO clone_request_events(request,at,state,body) VALUES(?,?,?,?)").run(r.id,r.updatedAt,r.state,JSON.stringify(r));
      }
    });
    const context=staffingContext("worker-a","manager-a","a-key");
    const notices=JSON.parse(context) as Array<{businessId:string;workload:{independent:string[];commitments:{agentId:string}[]}}>;
    expect(notices).toHaveLength(1);
    expect(notices[0].businessId).toBe("business-a");
    expect(notices[0].workload.independent).toEqual(["work-a"]);
    expect(notices[0].workload.commitments).toContainEqual({agentId:"worker-a",start:4000,end:8000});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
