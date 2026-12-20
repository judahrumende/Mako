import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { withFinance } from "../manual-finance.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { restartSalesDemandTest } from "../sales.js";
import { catalogueRevision, selectServices } from "../commerce/service-mandate.js";
import { commercialReadiness, confirmCommercialReadiness } from "../commerce/commercial-readiness.js";

it("requires dated Owner evidence for each configured scope and invalidates changed or expired evidence", () => {
  const home=mkdtempSync(join(tmpdir(),"commercial-readiness-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  try {
    withFinance(f=>{
      f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
      f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"});
    });
    privateWrite("sales-mail-session.json",JSON.stringify({clientId:"fixture",clientSecret:"fixture",accessToken:"fixture",
      refreshToken:"fixture",expiresAt:now+3600000,email:"seller@example.invalid"}));
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    restartSalesDemandTest({hypothesis:"Fixture CSV cleanup",channel:"introductions",serviceOnly:true,approved:true});
    const initial=commercialReadiness(now);
    expect(initial.ready).toBe(false);
    expect(initial.items.map(i=>i.status)).toEqual(["configured","configured","configured","configured"]);
    for(const item of initial.items){
      confirmCommercialReadiness(item.id,"Owner reviewed fixture "+item.id,true,now);
    }
    expect(commercialReadiness(now).ready).toBe(true);
    expect(commercialReadiness(now+7*86400000).ready).toBe(false);
    withFinance(f=>f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"987654321"}));
    const changed=commercialReadiness(now);
    expect(changed.items.find(i=>i.id==="receiving")?.status).toBe("configured");
    expect(changed.ready).toBe(false);
  } finally {vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
