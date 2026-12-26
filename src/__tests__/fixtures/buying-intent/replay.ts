import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, vi } from "vitest";
import { createConfiguredAgent } from "../../../local-config.js";
import { withFinanceDatabase } from "../../../manual-finance.js";
import { reconcileVentures } from "../../../commerce/ventures.js";
import { reconcileCustomerFinders, managerQualifications, managerQualificationById, managerProspectHistory } from "../../../commerce/customer-finder.js";
import { runDiscoverySchedules, discoveryScheduleStatus } from "../../../commerce/discovery-scheduler.js";
import { withSales } from "../../../sales-store.js";
import { demandStore } from "../../../sales-demand.js";
import { copySchema } from "../../../commerce/business-copies.js";
import { configureBusinessInbox } from "../../../commerce/business-sellers.js";
import { selectServices,catalogueRevision } from "../../../commerce/service-mandate.js";
import { decideCommunication } from "../../../commerce/communication-mandate.js";
import { bindIntroductionSeller } from "../../../commerce/scoped-introductions.js";
import { recordBusinessInbound } from "../../../sales.js";
import { createServer } from "node:http";
import { commercialProofRoute } from "../../../dashboard/commercial-proof-route.js";
import type { FunnelCohort } from "../../../commerce/commercial-funnel.js";
import { communicationEffects } from "../../../commerce/communication-effects.js";
import { buyerCounts } from "../../../commerce/portfolio-buyers.js";
import { withOperationReadSnapshot } from "../../../commerce/commercial-store.js";
import { importPublicRequest, requestsSource } from "../../../commerce/discovery-source-requests.js";
import { importDirectorySnapshot, directorySource } from "../../../commerce/discovery-source-directory.js";
import { importTenderSnapshot, tendersSource } from "../../../commerce/discovery-source-tenders.js";
import { importMarketplaceSnapshot, marketplaceSource } from "../../../commerce/discovery-source-marketplace.js";
import { authorizePartnerReferral, importPartnerReferrals, referralsSource } from "../../../commerce/discovery-source-referrals.js";
import { importSignalSnapshot, signalsSource } from "../../../commerce/discovery-source-signals.js";
import { inboundSource } from "../../../commerce/discovery-inbound.js";
import type { Observation } from "./corpus.js";

async function staff(){
  for (const [i,id] of ["mira","sol"].entries()){
    const assignment={method:i+1,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:"approved-"+id});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const job="approved-"+id;
      const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:job,fingerprint:"abc",lessonIds:[],method:i+1,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(job,id,JSON.stringify(request),JSON.stringify(assignment),id,i+1);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(job,id,id);
    });
  }
  const now=Date.now();
  reconcileVentures(["mira","sol"].map((managerId,i)=>({key:"method-"+(i+1)+"-plan-1-v1",name:managerId,brief:"Offer",managerId,startedAt:now-1000,
    exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"})),now);
  return {now,finders:reconcileCustomerFinders()};
}

const sources = [requestsSource, directorySource, tendersSource, marketplaceSource, referralsSource, signalsSource, inboundSource];
const account = "seller@example.com", serviceId = "csv-cleanup";
const permission = "Synthetic data for offline evaluation only";

function importCases(businessId: string, rows: Observation[], now: number) {
  selectServices([serviceId], 0, catalogueRevision, true);
  withSales(db => {
    demandStore(db);
    copySchema(db);
    db.prepare("INSERT INTO business_copies(id,template,brand,identity,snapshot) VALUES('copy','csv-cleanup','North','north','{}')").run();
  });
  configureBusinessInbox("copy", account, true);
  decideCommunication({businessId, seller:account, offerId:serviceId, recipients:["unused@example.net"],
    channel:"email", classes:["reply"], maxPerRecipient:1, windowHours:24, maxPerWindow:1, expiresAt:now+86400000}, 0, true);
  bindIntroductionSeller({businessId, copyId:"copy", confirmed:true});
  const common = {businessId, confirmed:true, permission, attribution:"Synthetic publisher"};
  const partner = { ...common, partnerId:"guild", partnerName:"Guild", purpose:serviceId, sourceUrl:"https://guild.example/feed" };
  authorizePartnerReferral(partner);
  const unsupported: Record<string, string> = {};
  for (const o of rows) {
    const {id, domain, observedAt, text} = o;
    const organizationUrl = "https://" + domain + "/";
    const input = {...common, observedAt, text, serviceId, window:id,
      status:o.withdrawn ? "withdrawn" : "open", deadline:o.close === null ? undefined : new Date(o.close).toISOString()};
    if (o.source === "requests") {
      try {
        importPublicRequest({...input, organizationUrl, url:organizationUrl + id});
      } catch (e) {
        // Dates the baseline cannot represent must remain in the denominators.
        if (!(e instanceof Error) || !["Use an ISO UTC deadline.", "Provide a past observation time."].includes(e.message)) throw e;
        unsupported[id] = e.message;
      }
    } else if (o.source === "marketplace") {
      importMarketplaceSnapshot({...input, platform:"upwork", response:"platform-only",
        listingType:o.listing ?? "buyer-request", url:"https://www.upwork.com/jobs/~" + id, buyerId:domain});
    } else if (o.source === "inbound") {
      recordBusinessInbound(account, {id, threadId:id, from:"office@" + domain, subject:"[North] CSV cleanup", text, receivedAt:observedAt});
    }
  }
  for (const source of ["signals", "referrals", "directory", "tenders"]) {
    const group = rows.filter(o => o.source === source);
    for (let i=0; i<group.length; i+=100) {
      const batch = group.slice(i,i+100);
      if (source === "tenders") importTenderSnapshot({...common, sourceUrl:"https://www.tenders.gov.au/Atm/Show/synthetic",
        records:batch.map(o => ({noticeId:o.id, issuer:o.domain, issuerUrl:"https://" + o.domain, serviceId,
          observedAt:o.observedAt, deadline:o.close, revision:0, status:o.withdrawn ? "withdrawn" : "open",
          eligibility:"eligible", eligibilityEvidence:"Australian suppliers accepted", text:o.text}))});
      if (source === "directory") importDirectorySnapshot({...common, sourceUrl:"https://registry.example/entries",
        records:batch.map(o => ({recordId:o.id, organization:o.domain, verifiedOrganization:o.domain, domain:o.domain,
          verificationUrl:"https://" + o.domain, observedAt:o.observedAt, status:"current"}))});
      if (source === "signals") importSignalSnapshot({...common, records:batch.map(o => ({signalId:o.id,
        organization:o.domain.split(".")[0], buyerUrl:"https://" + o.domain, sourceUrl:"https://" + o.domain + "/" + o.id,
        observedAt:o.observedAt, serviceId, text:o.text, problemEvidence:o.text, status:"current"}))});
      if (source === "referrals") importPartnerReferrals({...partner, records:batch.map(o => ({recordId:o.id,
        partnerId:partner.partnerId, purpose:serviceId, identity:"domain:" + o.domain, observedAt:o.observedAt,
        need:o.text, status:"introduced"}))});
    }
  }
  return unsupported;
}

async function ownerRead(businessId: string, local: typeof fetch) {
  const server = createServer((request, response) => {
    const {pathname,searchParams} = new URL(request.url!, "http://127.0.0.1");
    void commercialProofRoute({request, response, pathname, searchParams});
  });
  try {
    await new Promise<void>((resolve,reject) => server.once("error",reject).listen(0,"127.0.0.1",resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing local address");
    const url = "http://127.0.0.1:" + address.port + "/api/commercial-proof/funnel?";
    async function get(params: Record<string,string>) {
      const response = await local(url + new URLSearchParams({businessId,...params}), {redirect:"error"});
      const body = await response.json();
      expect(response.status).toBe(200);
      expect(body.availability).toBe("available");
      return body;
    }
    const list = await get({});
    expect(list.cohorts).toHaveLength(list.total); // seven sources fit a single page
    const cohorts: FunnelCohort[] = [];
    for (const summary of list.cohorts) {
      expect(summary.businessId).toBe(businessId);
      const {cohort} = await get({detail:"1", ...(summary.source ? {source:summary.source} : {})});
      expect(cohort).toMatchObject({businessId, source:summary.source});
      cohorts.push(cohort);
    }
    return cohorts;
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

export async function replay(rows: Observation[], now: number) {
  const home = mkdtempSync(join(tmpdir(), "mako-457-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","0");
  const local = globalThis.fetch;
  const deny = vi.fn(() => { throw Error("External fetch in offline replay"); });
  vi.stubGlobal("fetch", deny);
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(now);
  try {
    const {finders:[{businessId,managerId}, other]} = await staff();
    const unsupported = importCases(businessId, rows, now);
    // A mixed wave can yield after 12 seconds of real CPU time. Give each
    // source a fixed turn so machine load cannot move first-source credit.
    const pages = [];
    for (const [index,source] of sources.entries()) {
      vi.setSystemTime(now + index*1000);
      for (let turn=0; turn<12; turn++) {
        await runDiscoverySchedules(Date.now(),[source]);
        const [page] = discoveryScheduleStatus(businessId,managerId,Date.now(),[source]).sources;
        expect(page).toMatchObject({state:"ready",reason:null,costTodayCents:0});
        if (page.completedPages && page.nextRun! > now+60_000) {
          pages.push(page);
          break;
        }
      }
      expect(pages.length,source.id).toBe(index+1);
    }
    expect(() => managerProspectHistory(businessId,other.managerId)).toThrow(/scope denied/);
    expect(managerProspectHistory(other.businessId,other.managerId)).toEqual([]);
    const history = withOperationReadSnapshot(() => {
      const result = [];
      for (;;) {
        const page = managerProspectHistory(businessId,managerId,result.length);
        result.push(...page);
        if (page.length < 100) return result;
      }
    });
    const ranked = managerQualifications(businessId,managerId,0,Date.now(),serviceId);
    const first = ranked[0];
    expect(first).toBeDefined();
    expect(managerQualificationById(businessId,managerId,first.buyerId,serviceId,Date.now())).toEqual(first);
    const cohorts = await ownerRead(businessId,local);
    const effects = {communication:communicationEffects().length, externalFetch:deny.mock.calls.length,
      allowed:history.filter(h => h.contact === "allowed").length};
    return {pages, history, ranked, cohorts, effects, unsupported, buyers:buyerCounts(businessId), at:Date.now()};
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
}
