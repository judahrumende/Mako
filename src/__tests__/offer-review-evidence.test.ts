import {it,expect,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {withSales} from "../sales-store.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {demandStore} from "../sales-demand.js";
import {recordOfferReviewEvidence,refreshOfferDecisions,offerDecisionFor} from "../commerce/offer-validation.js";

it("binds cost and buyer evidence to the current request without granting commitment",()=>{
  const home=mkdtempSync(join(tmpdir(),"offer-proof-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const now=Date.now();
    withSales(db=>{
      demandStore(db);
      db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES (42,'USD 2500 urgent supplier review','Purchasing','buyer-requests',?,60)").run(now-1000);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('obs',42,'buyer-request','https://example.org/request','Supplier review',?,?)")
        .run(now-500,JSON.stringify({fit:"supported",responseRoute:"Reply"}));
    });
    const proof={observationId:"obs",observedAt:now-100,buyerProblem:"Compare supplier lists",
      urgency:"Needed for the next order",workaround:"Manual spreadsheet comparison",
      price:{currency:"USD" as const,amountMinor:250000,source:"https://example.org/budget"},
      cost:{currency:"USD" as const,cashMinor:1000,labourMinutes:60,hourlyMinor:4000,source:"https://example.org/cost"},
      payment:{terms:"Bank settlement before delivery; timing unconfirmed",source:"https://example.org/terms"}};
    recordOfferReviewEvidence(42,proof,now);
    refreshOfferDecisions(now);
    const decision=offerDecisionFor(42,now);
    expect(decision?.reviewEvidence?.costFloorMinor).toBe(5000);
    expect(decision?.reviewEvidence?.workaround).toBe("Manual spreadsheet comparison");
    expect(decision?.commitmentAuthorized).toBe(false);
    expect(decision?.reason).toMatch(/quantit|margin|savings/i);
    expect(offerDecisionFor(42,now+31*86400000)).toBeUndefined();
    expect(()=>recordOfferReviewEvidence(42,{...proof,observationId:"other"},now)).toThrow();
    expect(()=>recordOfferReviewEvidence(42,{...proof,price:{...proof.price,source:"http://example.org"}},now)).toThrow();
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    withSales(db=>{
      db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic) VALUES (43,'CSV cleanup','Operations','buyer-requests',?,60,'csv-cleanup',1)").run(now-1000);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('csv',43,'buyer-request','https://example.org/csv','Need CSV cleanup',?,?)")
        .run(now-500,JSON.stringify({fit:"supported",responseRoute:"Reply"}));
    });
    refreshOfferDecisions(now);
    expect(offerDecisionFor(43,now)?.decision).toBe("test");
    const expensive={...proof,observationId:"csv",price:{...proof.price,currency:"AUD" as const,amountMinor:4900},
      cost:{...proof.cost,currency:"AUD" as const,cashMinor:5000}};
    recordOfferReviewEvidence(43,expensive,now);
    expect(offerDecisionFor(43,now)).toBeUndefined();
    refreshOfferDecisions(now);
    expect(offerDecisionFor(43,now)).toMatchObject({decision:"defer",commitmentAuthorized:false});
    withSales(db=>db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt) VALUES ('withdrawal',43,'loss','https://example.org/csv','Withdrawn',?)").run(now));
    expect(offerDecisionFor(43,now)).toBeUndefined();

  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
