import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { reconcileCustomerFinders, finderAssignment, finderAssignmentsBatch, handoffProspect, managerProspects, managerQualifications, managerFinderContext, handoffProspects, replaceCustomerFinder, pauseCustomerFinder } from "../commerce/customer-finder.js";
import { operationStore } from "../commerce/commercial-mandate.js";

const funding=vi.hoisted(()=>({available:true}));
vi.mock("../commerce/commercial-launch-clock.js",()=>({startCommercialClockIfReady:()=>{}}));
vi.mock("../commerce/growth-service.js",async original=>({...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>funding.available}));

vi.mock("../commerce/commercial-mandate.js", async original => ({
  ...await original<typeof import("../commerce/commercial-mandate.js")>(), commercialEnabled: () => true,
}));

it("[AQ-03] assigns one scoped finder per operating Business and preserves handoffs on replacement", async () => {
  const home = mkdtempSync(join(tmpdir(), "finder-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    for (const [i, id] of ["mira", "sol"].entries()) {
      const assignment = {method:i+1,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
      const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:"approved-"+id});
      const file=join(dir,"agent.json");
      const config=JSON.parse(readFileSync(file,"utf8"));
      writeFileSync(file,JSON.stringify({...config,providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
      withFinanceDatabase(db => {
        db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
          CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
        const jobId = "approved-" + id;
        const request = {id,name:id,instructions:"Manage",provider:"openai",approval:{jobId,fingerprint:"abc",lessonIds:[],method:i+1,plan:1}};
        db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(jobId,id,JSON.stringify(request),JSON.stringify(assignment),id,i+1);
        db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(jobId,id,id);
      });
    }
    const now=Date.now();
    const input = (key:string, managerId:string, automatic=false) => ({key,name:key,brief:"Offer",managerId,startedAt:now-1000,
      exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence",automatic});
    reconcileVentures([input("method-1-plan-1-v1","mira"),input("method-2-plan-1-v1","sol"),
      input("demand:3","trial",true)],now);
    const first=reconcileCustomerFinders();
    expect(first).toHaveLength(2);
    expect(reconcileCustomerFinders()).toEqual(first);
    const [a,b]=first;
    expect(finderAssignment(a.businessId)?.id).toBe(a.id);
    const batch=()=>finderAssignmentsBatch([a.businessId,b.businessId,a.businessId,"missing"]);
    expect([...batch().keys()].sort()).toEqual([a.businessId,b.businessId].sort());
    expect(batch().get(a.businessId)).toEqual(finderAssignment(a.businessId));
    expect(batch().get(b.businessId)).toEqual(finderAssignment(b.businessId));
    // A stale assignment must never inherit the replacement manager's authority.
    operationStore(true,db=>db.prepare("UPDATE customer_finders SET managerId=? WHERE businessId=?").run(b.managerId,a.businessId));
    expect(batch().get(a.businessId)?.status).toBe("unavailable");
    expect(batch().get(a.businessId)).toEqual(finderAssignment(a.businessId));
    operationStore(true,db=>db.prepare("UPDATE customer_finders SET managerId=? WHERE businessId=?").run(a.managerId,a.businessId));
    const prospect={identity:"org-1",source:"public-request-1",observedAt:now,fit:"Matches offer",
      need:"Request for help",contact:"unknown" as const};
    handoffProspect(a.businessId,a.id,prospect);
    handoffProspect(a.businessId,a.id,prospect);
    expect(managerProspects(a.businessId,a.managerId)).toHaveLength(1);
    expect(managerFinderContext(a.managerId)).toContain("org-1");
    expect(managerFinderContext(b.managerId)).toBe("");
    funding.available=false;
    expect(finderAssignment(a.businessId)?.status).toBe("unfunded");
    expect(batch().get(a.businessId)?.status).toBe("unfunded");
    expect(()=>handoffProspects(a.businessId,a.id,[prospect])).toThrow();
    funding.available=true;
    expect(()=>managerProspects(a.businessId,b.managerId)).toThrow();
    expect(()=>handoffProspect(b.businessId,a.id,prospect)).toThrow();
    pauseCustomerFinder(a.businessId,true);
    expect(finderAssignment(a.businessId)?.status).toBe("paused");
    expect(batch().get(a.businessId)?.status).toBe("paused");
    expect(()=>handoffProspect(a.businessId,a.id,prospect)).toThrow();
    const replacement=replaceCustomerFinder(a.businessId);
    expect(replacement.id).not.toBe(a.id);
    expect(managerProspects(a.businessId,a.managerId)).toHaveLength(1);
    expect(replacement.status).toBe("paused");
    pauseCustomerFinder(a.businessId,false);
    expect(finderAssignment(a.businessId)?.status).toBe("active");
    expect(()=>handoffProspect(a.businessId,a.id,prospect)).toThrow();

    const active=finderAssignment(a.businessId)!;
    const day=86400000;
    const request={...prospect,identity:"buyer-current",source:"request-window-1",intentKey:"window-1",
      observedAt:now-day,sourceKind:"request" as const,offerId:"csv-cleanup",
      fitEvidence:"supported" as const,deadline:now+day};
    handoffProspects(a.businessId,active.id,[
      request,
      {...request,identity:"buyer-old",source:"old",intentKey:"old",observedAt:now-31*day},
      {...request,identity:"buyer-mention",source:"mention",sourceKind:"signal",fitEvidence:"unverified"},
      {...request,identity:"buyer-unsuitable",source:"unsuitable",fitEvidence:"unsuitable"}
    ]);
    const ranked=managerQualifications(a.businessId,a.managerId,0,now,"csv-cleanup");
    expect(ranked[0].evidence.identity).toBe("buyer-current");
    expect(ranked[0].qualification).toMatchObject({state:"qualified",contact:"unknown"});
    expect(ranked.find(r=>r.evidence.identity==="buyer-old")?.qualification.state).toBe("expired");
    expect(ranked.find(r=>r.evidence.identity==="buyer-mention")?.qualification.state).toBe("watch");
    expect(ranked.find(r=>r.evidence.identity==="buyer-unsuitable")?.qualification.state).toBe("rejected");
    // Research ranking must see a high-value older candidate beyond the
    // qualification-first page, while the public qualification order stays stable.
    handoffProspects(a.businessId,active.id,Array.from({length:110},(_,i)=>({
      ...request,identity:"bulk-"+i,source:"bulk-source-"+i,intentKey:"bulk-intent-"+i,observedAt:now
    })));
    handoffProspect(a.businessId,active.id,{...request,identity:"priority-older",
      source:"priority-source",intentKey:"priority-intent",contact:"allowed",observedAt:now-day});
    const context=JSON.parse(managerFinderContext(a.managerId));
    expect(context.shortlist[0].identity).toBe("priority-older");
    expect(managerQualifications(a.businessId,a.managerId,0,now).some(r=>r.evidence.identity==="priority-older")).toBe(false);
    const originalSeen=ranked[0].firstSeenAt;
    handoffProspect(a.businessId,active.id,{...request,source:"request-window-2",intentKey:"window-2",observedAt:now});
    const renewed=managerQualifications(a.businessId,a.managerId,0,now).find(r=>r.evidence.identity==="buyer-current")!;
    expect(renewed.firstSeenAt).toBe(originalSeen);
    expect(renewed.buyerDisposition).toBe("renewed");
    expect(()=>managerQualifications(a.businessId,b.managerId)).toThrow();
    expect(managerQualifications(a.businessId,a.managerId,0,now,"different-offer")[0].qualification.state).not.toBe("qualified");
  } finally { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); }
});
