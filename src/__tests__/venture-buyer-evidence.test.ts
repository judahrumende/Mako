import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {operationStore} from "../commerce/commercial-mandate.js";
import {catalogueRevision} from "../commerce/service-mandate.js";
import {ventureEvidence} from "../commerce/venture-evidence.js";
import {judgePortfolio} from "../commerce/commercial-judge.js";

const funnel=vi.hoisted(()=>({
  cohorts:[{businessId:"business-1",trialId:1,source:"requests"},{businessId:"business-1",trialId:1,source:"partners"}],
  incomplete:false,
  duplicateSource:false,
}));
vi.mock("../commerce/commercial-funnel.js",()=>({
  readScopedCommercialSources:()=>({availability:"available",sources:funnel.duplicateSource?
    [...funnel.cohorts.map(c=>c.source),"requests"]:funnel.cohorts.map(c=>c.source)}),
  readScopedCommercialBuyerExposureEvidence:(_scope:{source:string})=>funnel.incomplete?{complete:false,count:0,buyerIds:[]}:
    _scope.source==="requests"?{complete:true,count:2,buyerIds:["buyer-a","buyer-b"]}:
      {complete:true,count:2,buyerIds:["buyer-b","buyer-c"]},
}));

it("bridges only the exact Owner-bound active trial cohort into Judge evidence",()=>{
  const home=mkdtempSync(join(tmpdir(),"venture-buyer-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const now=Date.now();
    withSales(db=>db.transaction(()=>{
      demandStore(db);
      db.prepare(`INSERT INTO demand_experiments(hypothesis,market,channel,startedAt,timeLimitMinutes,
        serviceId,automatic,automaticStop,offerVersion,businessCeilingMills) VALUES(?,?,?,?,?,?,?,?,?,?)`)
        .run("private","AU","buyer-requests",now-3*86400000,60,"csv-cleanup",0,0,"standard",1000);
    })());
    operationStore(true,db=>{
      db.exec("CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER,approvedAt INTEGER);");
      db.exec("CREATE TABLE service_decisions(version INTEGER PRIMARY KEY,catalogue TEXT,ids TEXT,at INTEGER);");
      db.prepare("INSERT INTO discovery_trial_bindings VALUES('business-1',1,'csv-cleanup',1,?)").run(now-1000);
      db.prepare("INSERT INTO service_decisions VALUES(1,?,?,?)").run(catalogueRevision,JSON.stringify(["csv-cleanup"]),now-1000);
    });
    const inputs=ventureEvidence(now);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({buyerIdentityComplete:true,uniquePermittedExposures:3});
    expect(JSON.stringify(inputs)).not.toContain("buyer-a");
    const comparison=judgePortfolio({reconciled:true,unallocatedCash:0,unallocatedLabor:0,unallocatedPurchases:0,missingTax:[]},inputs,now);
    expect(comparison.winner).toBeNull();
    expect(comparison.reason).toContain("Missing frozen buyer identity or unique permitted exposure evidence.");
    funnel.incomplete=true;
    const incomplete=ventureEvidence(now);
    expect(incomplete[0].buyerIdentityComplete).toBeUndefined();
    expect(incomplete[0].uniquePermittedExposures).toBeUndefined();
    funnel.incomplete=false;
    operationStore(true,db=>db.prepare("UPDATE discovery_trial_bindings SET serviceId='other-service'").run());
    const mismatched=ventureEvidence(now);
    expect(mismatched[0].buyerIdentityComplete).toBeUndefined();
    expect(mismatched[0].uniquePermittedExposures).toBeUndefined();
    operationStore(true,db=>db.prepare("UPDATE discovery_trial_bindings SET serviceId='csv-cleanup'").run());
    funnel.duplicateSource=true;
    const ambiguous=ventureEvidence(now);
    expect(ambiguous[0].buyerIdentityComplete).toBeUndefined();
    expect(ambiguous[0].uniquePermittedExposures).toBeUndefined();
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
