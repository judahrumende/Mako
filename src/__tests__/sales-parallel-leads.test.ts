import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { demandStore } from "../sales-demand.js";
import { withSales } from "../sales-store.js";
import { commercialEnabled, operationStore } from "../commerce/commercial-mandate.js";
import { reconcileVentures } from "../commerce/ventures.js";
import {
  addSalesLead, approvedSalesOrder, claimSalesMail, defaultSalesDraft, finishSalesMail,
  prepareParallelDrafts, qualifySalesLead, recordDemandEvidence, recordSalesReply,
  restartSalesDemandTest, salesDemandAttribution, salesLead, salesOfferTerms,
} from "../sales.js";

vi.mock("../commerce/commercial-launch-clock.js",()=>({startCommercialClockIfReady:()=>{}}));
vi.mock("../commerce/commercial-mandate.js", async original => ({
  ...await original<typeof import("../commerce/commercial-mandate.js")>(), commercialEnabled: vi.fn(() => true)
}));

it("isolates simultaneous drafts, approvals, time, closure and late acceptance", () => {
  const home = mkdtempSync(join(tmpdir(), "parallel-leads-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const parent = restartSalesDemandTest({ hypothesis: "Approved service", approved: true, offerVersion: "small" })!;
    const now = Date.now();
    const leads = [1,2,3].map(index => {
      const email = "buyer@lead" + index + ".example";
      const { lead } = addSalesLead({ organization: "Buyer " + index, sourceUrl: "https://lead" + index + ".example", evidence: "Requested quote" });
      qualifySalesLead(lead.id, email, "Requested this exact comparison");
      const experimentId = withSales(db => {
        const id = demandStore(db).startParallel({ parentId: parent.id, now, opportunityKey:"test-"+index,
          hypothesis:"Independent trial "+index, market:"Market "+index });
        db.prepare("INSERT INTO demand_parallel_leads VALUES (?,?)").run(lead.id,id);
        return id;
      });
      if (index < 3) recordDemandEvidence({leadId:lead.id,kind:"conversation",approved:true,evidence:"Buyer requested quote"});
      return { id:lead.id, email, experimentId };
    });
    const [a,b,c] = leads;
    reconcileVentures(leads.map(l => ({key:"demand:"+l.experimentId,name:"Test "+l.id,brief:"test",startedAt:now,exposure:0,
      netCents:null,pending:false,completed:false,priority:1,evidence:"test"})),Date.now());
    const time = {action:"record-demand-time",approved:true,minutes:10,requestId:"one",evidence:"Qualification work",experimentId:a.experimentId};
    expect(() => recordDemandEvidence({...time,leadId:b.id})).toThrow("does not match");
    recordDemandEvidence(time);
    expect(withSales(db=>demandStore(db,b.experimentId).current()?.minutes)).toBe(0);
    expect(withSales(db=>demandStore(db,a.experimentId).current()?.minutes)).toBe(10);
    expect(prepareParallelDrafts(20)).toBe(2);
    expect(prepareParallelDrafts(20)).toBe(0);
    expect(salesLead(c.id).messages).toHaveLength(0);
    const draft=salesLead(a.id).messages[0];
    expect(draft.body).toContain("AUD $99.00");
    const claim=(approved:boolean)=>claimSalesMail(draft.id,"fixture@example.invalid",approved,true);
    expect(()=>claim(false)).toThrow("Approve");
    vi.mocked(commercialEnabled).mockReturnValue(false);
    expect(()=>claim(true)).toThrow("paused");
    vi.mocked(commercialEnabled).mockReturnValue(true);
    claim(true);
    finishSalesMail(draft.id,{id:"sent",threadId:"fixture"});
    expect(withSales(db=>demandStore(db,b.experimentId).current()?.offers)).toBe(0);
    expect(withSales(db=>demandStore(db,a.experimentId).current()?.offers)).toBe(1);
    recordDemandEvidence({action:"close-demand-test",experimentId:a.experimentId,approved:true,evidence:"End one experiment"});
    expect(()=>defaultSalesDraft(a.id)).toThrow("End one experiment");
    recordSalesReply(a.id,{id:"accepted",from:a.email,text:"We accept the audit.",receivedAt:Date.now()});
    const order=approvedSalesOrder({id:a.id,replyId:"accepted",approved:true,terms:salesOfferTerms("audit",null),version:"small",
      inputFingerprint:"fixture",priorFingerprints:new Map()});
    expect(salesDemandAttribution()).toMatchObject([{experimentId:a.experimentId,orderId:order.acceptance.orderId}]);
    expect(withSales(db=>demandStore(db,b.experimentId).current()?.closedAt)).toBeNull();
    const bDraft = salesLead(b.id).messages[0];
    operationStore(true, db=>db.prepare("UPDATE ventures SET state='retired' WHERE key=?").run("demand:"+b.experimentId));
    expect(()=>claimSalesMail(bDraft.id,"fixture@example.invalid",true,true)).toThrow("paused");
    recordDemandEvidence({leadId:c.id,kind:"conversation",approved:true,evidence:"New question"});
    withSales(db=>db.prepare("UPDATE sales_leads SET consentExpiresAt=1 WHERE id=?").run(c.id));
    expect(prepareParallelDrafts(20)).toBe(0);
    expect(salesLead(c.id).messages).toHaveLength(0);
  } finally {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
