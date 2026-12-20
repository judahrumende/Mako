import {createServer} from "node:http";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect,vi} from "vitest";
import {operationStore} from "../commerce/commercial-mandate.js";
import {commercialProofRoute} from "../dashboard/commercial-proof-route.js";

it("pages cohort summaries and reads only the requested cohort details",async()=>{
  const home=mkdtempSync(join(tmpdir(),"commercial-dashboard-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const server=createServer((request,response)=>{
    const url=new URL(request.url??"/","http://127.0.0.1");
    void commercialProofRoute({request,response,pathname:url.pathname,searchParams:url.searchParams});
  });
  try{
    operationStore(true,db=>{
      db.exec(`CREATE TABLE ventures(id TEXT,managerId TEXT,state TEXT);
        CREATE TABLE customer_finders(businessId TEXT,managerId TEXT);`);
      for(let i=0;i<25;i++){
        const id="business-"+String(i).padStart(2,"0");
        db.prepare("INSERT INTO ventures VALUES(?,?,'active')").run(id,"manager-"+i);
        db.prepare("INSERT INTO customer_finders VALUES(?,?)").run(id,"manager-"+i);
      }
    });
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address || typeof address==="string")throw Error("No local address.");
    const url="http://127.0.0.1:"+address.port+"/api/commercial-proof/funnel";
    const first=await (await fetch(url)).json();
    expect(first.total).toBe(25);
    expect(first.cohorts).toHaveLength(20);
    expect(first.cohorts[0]).not.toHaveProperty("stages");
    const next=await (await fetch(url+"?offset=20")).json();
    expect(next.cohorts).toHaveLength(5);
    const detail=await (await fetch(url+"?detail=1&businessId=business-23")).json();
    expect(detail.availability).toBe("available");
    expect(detail.cohort.businessId).toBe("business-23");
    expect(detail.cohort.stages.length).toBeGreaterThan(0);
    const missing=await (await fetch(url+"?detail=1&businessId=missing")).json();
    expect(missing.cohort).toBeNull();
    expect((await fetch(url+"?offset=-1")).status).toBe(400);
    expect((await fetch(url+"?detail=1&trialId=bad&businessId=business-23")).status).toBe(400);
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});
