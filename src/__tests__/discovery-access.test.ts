import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {operationStore} from "../commerce/commercial-mandate.js";
import {readDiscoveryAccessBatch} from "../commerce/discovery-access.js";
import type {DiscoverySource} from "../commerce/discovery-scheduler.js";

it("reads each Business and source independently without hiding a revoked secondary source",()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-access-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  const source=(id:string,key:string):DiscoverySource=>({
    id,kind:"requests",inventory:()=>({key,permission:"Research only",dailyPages:1,
      dailyCostCents:0,pageCostCents:0,intervalMs:1000}),read:async()=>{throw Error("No provider calls");}
  });
  try{
    operationStore(true,db=>{
      db.exec("CREATE TABLE discovery_attempts(businessId TEXT,sourceId TEXT,scopeKey TEXT,state TEXT,createdAt INTEGER)");
      const insert=db.prepare("INSERT INTO discovery_attempts VALUES(?,?,?,?,?)");
      insert.run("b1","healthy","current","complete",now-1000);
      insert.run("b1","secondary","old","complete",now-2000);
      insert.run("b2","healthy","current","failed",now-1000);
    });
    const scopes=[{businessId:"b1",sourceId:"healthy"},{businessId:"b1",sourceId:"secondary"},
      {businessId:"b2",sourceId:"healthy"},{businessId:"b3",sourceId:"healthy"}];
    expect(readDiscoveryAccessBatch(scopes,now,[source("healthy","current"),source("secondary","new")])
      .map(r=>[r.businessId,r.sourceId,r.state])).toEqual([
        ["b1","healthy","available"],["b1","secondary","revoked"],
        ["b2","healthy","unavailable"],["b3","healthy","unknown"]]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("marks access unknown when the saved evidence cannot be read",()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-unreadable-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const source:DiscoverySource={id:"source",kind:"requests",inventory:()=>({
    key:"v1",permission:"Research only",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000
  }),read:async()=>{throw Error("No provider calls");}};
  try{
    operationStore(true,db=>db.exec("CREATE TABLE discovery_attempts(unrelated TEXT)"));
    expect(readDiscoveryAccessBatch([{businessId:"b",sourceId:"source"}],Date.now(),[source]))
      .toEqual([{businessId:"b",sourceId:"source",state:"unknown",observedAt:null}]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
