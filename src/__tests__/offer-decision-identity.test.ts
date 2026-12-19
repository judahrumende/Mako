import {it,expect,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {operationStore} from "../commerce/commercial-mandate.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {offerDecisionFor,offerDecisionPage,refreshOfferDecisions,recordOfferReviewEvidence} from "../commerce/offer-validation.js";
import * as catalog from "../skills/catalog-report.js";
import {auditOfferVersions} from "../sales-store.js";
const offerPrice=()=>auditOfferVersions.standard.amountCents;
const setOfferPrice=(value:number)=>{auditOfferVersions.standard.amountCents=value;};

function fixture(){
  const home=mkdtempSync(join(tmpdir(),"offer-identity-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  withSales(db=>{
    demandStore(db);
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES (42,'Supplier review','Purchasing','buyer-requests',?,60)").run(now-1000);
    db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('obs',42,'buyer-request','https://example.org/request','Supplier price list comparison',?,?)")
      .run(now-500,JSON.stringify({fit:"supported",responseRoute:"Reply"}));
  });
  return {now,close(){vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}};
}

it("keeps the recorded decision when the verified sample is formatted differently",()=>{
  const f=fixture();
  try{
    refreshOfferDecisions(f.now);
    const saved=offerDecisionFor(42,f.now);
    expect(saved?.decision).toBe("test");
    const compare=catalog.compareCatalogs;
    vi.spyOn(catalog,"compareCatalogs").mockImplementation((...args)=>{
      const result=compare(...args);
      return {...result,artifact:JSON.stringify(JSON.parse(result.artifact),null,2)};
    });
    expect(offerDecisionFor(42,f.now)).toEqual(saved);
    refreshOfferDecisions(f.now+1);
    expect(offerDecisionPage(0,42).total).toBe(1);
  }finally{f.close();}
});

it("requires reassessment for changed evidence and legacy identities without losing history",()=>{
  const f=fixture();
  try{
    refreshOfferDecisions(f.now);
    const proof={observationId:"obs",observedAt:f.now,buyerProblem:"Compare supplier lists",urgency:"Next order",workaround:"Manual",
      price:{currency:"AUD" as const,amountMinor:29900,source:"https://example.org/price"},
      cost:{currency:"AUD" as const,cashMinor:1000,labourMinutes:0,hourlyMinor:0,source:"https://example.org/cost"},
      payment:{terms:"Prepaid",source:"https://example.org/payment"}};
    recordOfferReviewEvidence(42,proof,f.now);
    expect(offerDecisionFor(42,f.now)).toBeUndefined();
    refreshOfferDecisions(f.now);
    expect(offerDecisionFor(42,f.now)?.decision).toBe("test");
    operationStore(true,db=>db.prepare("UPDATE offer_validation SET fingerprint=? WHERE id=(SELECT max(id) FROM offer_validation WHERE experimentId=42)").run("a".repeat(64)));
    expect(offerDecisionFor(42,f.now)).toBeUndefined();
    refreshOfferDecisions(f.now+1);
    expect(offerDecisionFor(42,f.now+1)?.decision).toBe("test");
    expect(offerDecisionPage(0,42).total).toBe(3);
    expect(offerDecisionFor(42,f.now+31*86400000)).toBeUndefined();
  }finally{f.close();}
});

it("invalidates a decision when service approval is revoked or revised",()=>{
  const f=fixture();
  try{
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    withSales(db=>{
      db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic) VALUES (43,'CSV cleanup','Operations','buyer-requests',?,60,'csv-cleanup',1)").run(f.now-1000);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('csv',43,'buyer-request','https://example.org/csv','Need CSV cleanup',?,?)")
        .run(f.now-500,JSON.stringify({fit:"supported",responseRoute:"Reply"}));
    });
    refreshOfferDecisions(f.now);
    expect(offerDecisionFor(43,f.now)?.decision).toBe("test");
    selectServices(["csv-cleanup"],1,catalogueRevision,true);
    expect(offerDecisionFor(43,f.now)).toBeUndefined();
    refreshOfferDecisions(f.now+1);
    selectServices([],2,catalogueRevision,true);
    expect(offerDecisionFor(43,f.now+1)).toBeUndefined();
    refreshOfferDecisions(f.now+2);
    expect(offerDecisionFor(43,f.now+2)?.decision).toBe("defer");
  }finally{f.close();}
});

it("requires reassessment when the quoted offer changes",()=>{
  const f=fixture();
  const original=offerPrice();
  try{
    refreshOfferDecisions(f.now);
    expect(offerDecisionFor(42,f.now)?.decision).toBe("test");
    setOfferPrice(original+100);
    expect(offerDecisionFor(42,f.now)).toBeUndefined();
    refreshOfferDecisions(f.now+1);
    expect(offerDecisionPage(0,42).total).toBe(2);
  }finally{setOfferPrice(original);f.close();}
});
