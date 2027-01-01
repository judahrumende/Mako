import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readFinanceOverview} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {offerDecisionFor,refreshOfferDecisions} from "../commerce/offer-validation.js";
import {serviceOrders} from "../commerce/service-orders.js";
import {communicationEffects} from "../commerce/communication-effects.js";

it("verifies a private CSV example without bank readiness or commercial effects",()=>{
  const home=mkdtempSync(join(tmpdir(),"private-offer-research-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const now=Date.now();
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    withSales(db=>{
      demandStore(db);
      db.prepare(`INSERT INTO demand_experiments
        (id,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic)
        VALUES (1,'CSV cleanup','Australian purchasing teams','buyer-requests',?,60,'csv-cleanup',1)`)
        .run(now-1000);
      db.prepare(`INSERT INTO demand_observations
        (id,experimentId,kind,sourceUrl,evidence,recordedAt,details)
        VALUES ('private-request',1,'buyer-request','https://example.org/request','Need a CSV cleanup',?,?)`)
        .run(now-500,JSON.stringify({fit:"supported",responseRoute:"Owner-reviewed route"}));
    });

    refreshOfferDecisions(now);

    expect(offerDecisionFor(1,now)).toMatchObject({
      decision:"test",
      price:"AUD 49.00",
      sample:expect.stringContaining("Private example verified · cleaned.csv"),
      commitmentAuthorized:false,
    });
    expect(readFinanceOverview(null)).toMatchObject({bank:null,budget:{configured:false}});
    expect(serviceOrders()).toEqual([]);
    expect(communicationEffects()).toEqual([]);
  }finally{
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
