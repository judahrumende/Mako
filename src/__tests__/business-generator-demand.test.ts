import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withSales } from "../sales-store.js";
import { addSalesLead, recordBusinessInbound, recordDemandEvidence, salesOrganizationIds,
  salesLead } from "../sales.js";
import { createBusinessPlan, businessPlanWorkspaceId, readBusinessPlan } from "../commerce/business-plan-store.js";
import type { SourceRef, CreateBusinessPlanInput } from "../commerce/business-plans.js";
import { sourcedOfferEvidence } from "../commerce/offer-review-evidence.js";
import { composeOffer } from "../commerce/offer-contract.js";
import { commercialMandate } from "../commerce/commercial-mandate.js";
import { catalogueRevision, selectServices } from "../commerce/service-mandate.js";
import { refreshOfferDecisions } from "../commerce/offer-validation.js";
import { reviewPlanDemand, type DemandObservation } from "../commerce/demand-businesses.js";
import { readPlanDemand, recordPlanEvidence, planEvidenceHistory } from "../commerce/plan-evidence.js";
import { operationStore } from "../commerce/commercial-store.js";

import { execFileSync } from "node:child_process";

const day = 86_400_000;
const now = Date.UTC(2026, 11, 24);
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "plan-demand-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  selectServices(["csv-cleanup"], 0, catalogueRevision, true);
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function finding(id:number, change:Partial<DemandObservation> = {}): DemandObservation {
  return { observationId:"obs"+id, requestId:"request"+id, findingId:"csv", evidenceRevision:1,
    observedAt:now-1000, validUntil:null, buyerId:"org"+id, buyer:"Buyer "+id,
    kind:"request", originalId:"obs"+id, versionDigest:"csv-v1",
    source:"https://buyer"+id+".example.org/request", priceMinor:4900, currency:"AUD",
    responseRoute:"request portal", channel:"buyer-requests", ...change };
}
const terms = {workspaceId:"main",planId:"csv",revision:1, versionDigest:"csv-v1", currency:"AUD" as const, priceMinor:4900 };
// Simulated upstream authority only. Sales has no private-plan grant reader.
const acquisition = () => ({...terms, channel:"buyer-requests" as const, state:"pass" as const,
  reasons:[],checkedAt:now, validUntil:now+day, grantRevision:3,evidenceRef:"grant-3"});
it("counts independent organisations, excluding reposts, staff and summaries from repeated demand", () => {
  const sources = [finding(1), finding(2, {kind:"need", requestId:null}),
    finding(3, {originalId:"obs1", requestId:"request1"}), finding(4, {buyerId:"org1"}),
    finding(5, {kind:"summary"})];
  expect(reviewPlanDemand(terms, "repeated", sources, now)).toMatchObject({ state:"hold", buyerCount:2 });
  expect(reviewPlanDemand(terms, "repeated", [...sources, finding(6, {kind:"need", requestId:null})], now, acquisition))
    .toMatchObject({ state:"pass", buyerCount:3, requestBuyerCount:1, commitmentAuthorized:false });
});

it("requires price, response route and exact scope on the same current direct request", () => {
  expect(reviewPlanDemand(terms, "direct", [finding(1)], now))
    .toMatchObject({ state:"pass", buyerCount:1, requestBuyerCount:1, requestId:"request1" });
  for (const changed of [{ priceMinor:4899 }, { currency:"USD" as const }, { responseRoute:null },
    { versionDigest:"other" }, { observedAt:now-30*day }, { observedAt:now+1 }, { validUntil:now },
    { refreshedAt:now-day }, { trialStartedAt:now-14*day }, { deadline:now }]) {
    expect(reviewPlanDemand(terms, "direct", [finding(1, changed)], now).state).toBe("hold");
  }
  expect(reviewPlanDemand(terms, "direct", [finding(1, {priceMinor:null}), finding(2, {responseRoute:null})], now).state)
    .toBe("hold");
});

it("rechecks each public finding independently without pooling, duplicating or refreshing a buying request", () => {
  const pair = [finding(1, {refreshedAt:now-500}), finding(2, {refreshedAt:now-500})];
  const other = finding(3, {findingId:"csv-alt", refreshedAt:now-500});
  const fourth = finding(4, {findingId:"csv-alt", refreshedAt:now-500});
  const check = (rows:DemandObservation[]) => reviewPlanDemand(terms, "public-trial", rows, now, acquisition);
  expect(check([...pair, other])).toMatchObject({state:"hold", reasons:[expect.stringMatching(/each finding/)]});
  expect(check([...pair, other, fourth])).toMatchObject({state:"pass", validUntil:now+day-500});
  expect(check([...pair, other, {...fourth, requestId:other.requestId}]).state).toBe("hold");
  expect(check([...pair, other, {...fourth, refreshedAt:now-day}]).state).toBe("hold");
  expect(check([...pair, other, {...fourth, refreshedAt:undefined}]).state).toBe("hold");
  expect(reviewPlanDemand(terms,"public-trial",[...pair,other,fourth],now).state).toBe("hold");
});


const account = "intake@seller.example";
function inbound(id:number, text = "Please quote for CSV cleanup. Budget AUD 49.00. Please reply to this email by 2026-12-25.",
    receivedAt = now-1000) {
  const organization = "Buyer " + id;
  const host = "buyer" + id + ".example.org";
  const message = {id:"msg-"+id,threadId:"thread-"+id,from:"buyer@"+host,subject:"Request for quote",text,receivedAt};
  recordBusinessInbound(account,message);
  const contact = salesOrganizationIds().find(r => salesLead(r.leadId).sourceUrl === "mailto:"+message.from)!;
  const org = addSalesLead({organization,sourceUrl:"https://"+host,evidence:"Verified purchasing organisation."});
  recordDemandEvidence({approved:true,action:"link-demand-organization",leadId:contact.leadId,
    organizationId:org.lead.id,evidence:"Verified sender belongs to the purchasing organisation."});
  return {message,organization,leadId:contact.leadId};
}

function source(id:number):SourceRef {
  const evidence = sourcedOfferEvidence("msg-"+id,now);
  if (!evidence) throw Error("Original inbox request unavailable.");
  const {observationId,requestId,observedAt,validUntil} = evidence;
  return {observationId,requestId,observedAt,validUntil,findingId:null,evidenceRevision:1};
}

function proposal(id:string, sourceRefs:SourceRef[], extra:Partial<CreateBusinessPlanInput>={}) {
  return createBusinessPlan({workspaceId:businessPlanWorkspaceId(),requestId:id,opportunityId:id,
    internalName:"Clear Rows",templateId:"csv-cleanup",problem:"Repeated rows",sourceRefs,...extra},now);
}

it("Chief review matches a real qualified catalogue proposal to an attributed inbox request without activation", () => {
  const {leadId} = inbound(1);
  const ref = source(1);
  const plan = proposal("original",[ref]);
  refreshOfferDecisions(now);
  expect(readPlanDemand(plan,now)).toMatchObject({state:"pass",route:"direct",buyerCount:1,
    requestId:ref.requestId,commitmentAuthorized:false,validUntil:Date.UTC(2026,11,26),
    sources:[expect.objectContaining({priceMinor:4900,observedAt:now-1000,sourceHost:"buyer1.example.org"})]});
  expect(ref.requestId).not.toBe(ref.observationId);
  expect(readBusinessPlan(plan.workspaceId,plan.planId)?.admissionId).toBeNull();
  expect(salesLead(leadId)).toMatchObject({stage:"found",consent:null,orderId:null});
  expect(commercialMandate()).toBeFalsy();
});

it("keeps three attributed requests private without an acquisition grant even with recognised or malformed service selection", () => {
  const refs = [1,2,3].map(id => { inbound(id); return source(id); });
  const plan = proposal("repeated",refs);
  for (const at of [now,now+1]) {
    refreshOfferDecisions(at);
    expect(readPlanDemand(plan,at)).toMatchObject({route:"repeated",buyerCount:3,state:"hold",
      nextStep:expect.stringMatching(/acquisition/i),commitmentAuthorized:false});
    operationStore(true,db => db.prepare("UPDATE service_decisions SET ids=?").run('["csv-cleanup","unknown"]'));
  }
  const rows = [finding(1),finding(2),finding(3)];
  expect(reviewPlanDemand(terms,"repeated",rows.map(o => ({...o, acquisitionRef:"buyer-requests:1"})),now).state).toBe("hold");
  for (const change of [{state:"hold" as const},{workspaceId:"other"},{grantRevision:0},{revision:2},
    {versionDigest:"other"},{validUntil:now},{channel:"inbound" as const}])
    expect(reviewPlanDemand(terms,"repeated",rows,now,() => ({...acquisition(),...change})).state).toBe("hold");
});

it("explains missing price, unsupported scope and unverified generated identity separately from absent demand", () => {
  inbound(1);
  const refs = [source(1)];
  const unknown = proposal("unknown",refs,{economics:{priceMinor:null}});
  const composed = proposal("generated",refs,{...composeOffer("csv-cleanup"),economics:{priceMinor:4900}});
  const wider = proposal("wider",refs,{promise:"Include Excel workbooks",economics:{priceMinor:4900}});
  const audience = proposal("audience",refs,{buyer:"Other organisation"});
  const excluded = proposal("excluded",refs,{exclusions:["Remove empty rows"]});
  const other = proposal("foreign",refs,{workspaceId:"other"});
  refreshOfferDecisions(now);
  expect(readPlanDemand(unknown,now)).toMatchObject({state:"hold",nextStep:expect.stringMatching(/price/i)});
  expect(composed.offerId).not.toBe(composed.templateId);
  for (const p of [composed,wider]) expect(readPlanDemand(p,now)).toMatchObject({
    state:"hold", nextStep:expect.stringMatching(/generated offer/i)});
  expect(readPlanDemand(audience,now)).toMatchObject({state:"hold",nextStep:expect.stringMatching(/audience/i)});
  expect(readPlanDemand(excluded,now)).toMatchObject({state:"hold",nextStep:expect.stringMatching(/scope/i)});
  expect(readPlanDemand(other,now).state).toBe("unavailable");
  expect(planEvidenceHistory(other)).toEqual([]);
});

it("isolates a malformed source, reassesses corrections after restart and preserves earlier evidence", () => {
  const a = inbound(1), b = inbound(2), c = inbound(3);
  const plans = [a,b,c].map((r,i) => proposal("p"+i,[source(i+1)],{buyer:r.organization}));
  refreshOfferDecisions(now);
  refreshOfferDecisions(now+1);
  expect(plans.map(p => planEvidenceHistory(p).map(r => r.state))).toEqual([["pass"],["pass"],["pass"]]);
  withSales(db => db.prepare("UPDATE sales_inbound SET text=? WHERE id=?").run(Buffer.from("broken"),a.message.id));
  recordBusinessInbound(account,{...b.message,id:"buyer-withdrawal",text:"We withdrew this request.",receivedAt:now});
  refreshOfferDecisions(now+2);
  const refs = plans.map(({workspaceId,planId,revision}) => ({workspaceId,planId,revision}));
  const after = JSON.parse(execFileSync(process.execPath,["--import","tsx","--input-type=module","-e",
    `import {readPlanDemand} from './src/commerce/plan-evidence.ts';
     console.log(JSON.stringify(${JSON.stringify(refs)}.map(ref=>readPlanDemand(ref,${now+3}))))`],
    {encoding:"utf8",env:{...process.env,ARCHIPELAGO_HOME:home}}));
  expect(after.map((r:{state:string}) => r.state)).toEqual(["unavailable","hold","pass"]);
  expect(planEvidenceHistory(plans[1]).map(r => r.state)).toEqual(["hold","pass"]);
  expect(planEvidenceHistory(plans[2])).toHaveLength(1);
  expect(readPlanDemand({...refs[2],revision:2},now).state).toBe("unavailable");
  expect(() => recordPlanEvidence({ref:refs[2],versionDigest:"other",route:"direct"},now+4)).toThrow(/revision/);
},60000);

it("keeps the original request clock across reposts, rejects unrelated mail and respects the earlier deadline", () => {
  const {message} = inbound(1);
  const original = source(1);
  const plan = proposal("dated",[original]);
  refreshOfferDecisions(now);
  expect(readPlanDemand(plan,Date.UTC(2026,11,26)).state).toBe("hold");
  inbound(2, message.text, now-30*day);
  expect(sourcedOfferEvidence("msg-2",now)).toBeUndefined();
  inbound(3, "AI summary: "+message.text);
  expect(sourcedOfferEvidence("msg-3",now)).toBeUndefined();
  inbound(4, message.text.replace("Please reply to this email","Response route unknown"));
  expect(sourcedOfferEvidence("msg-4",now)).toBeUndefined();
  recordBusinessInbound(account,{...message,id:"repost",threadId:"mirror",receivedAt:now});
  expect(sourcedOfferEvidence("repost",now)).toBeUndefined();
  expect(sourcedOfferEvidence(message.id,now)?.observedAt).toBe(original.observedAt);
  const changedUrl = [finding(1,{observedAt:now-30*day}),
    finding(2,{requestId:"request1",originalId:"obs1",source:"https://mirror.example.org/new-url"})];
  expect(reviewPlanDemand(terms,"direct",changedUrl,now)).toMatchObject({state:"hold",buyerCount:0});
});

it("holds unsupported finding revisions, foreign identities, unlinked leads and missing Sales without refreshing history", () => {
  const {message} = inbound(1);
  const ref = source(1);
  const original = proposal("actual",[ref]);
  const publicPlan = proposal("public",[{...ref,findingId:"public-feed"}],{buyer:"Buyer 1"});
  recordBusinessInbound(account,{...message,id:"unlinked",threadId:"other",from:"outsider@outside.example.org"});
  expect(sourcedOfferEvidence("unlinked",now)).toBeUndefined();
  refreshOfferDecisions(now);
  expect(readPlanDemand(publicPlan,now)).toMatchObject({state:"hold",nextStep:expect.stringMatching(/finding revision/)});
  expect(readPlanDemand({...original,workspaceId:"other"},now).state).toBe("unavailable");
  vi.stubEnv("MAKO_DISABLE_PLAN_EVIDENCE","1");
  expect(readPlanDemand(original,now).state).toBe("hold");
  refreshOfferDecisions(now);
  expect(planEvidenceHistory(original)).toHaveLength(1);
  vi.stubEnv("MAKO_DISABLE_PLAN_EVIDENCE","0");
  renameSync(join(home,"sales.db"),join(home,"sales-unavailable.db"));
  refreshOfferDecisions(now+1);
  expect(readPlanDemand(original,now+1).state).toBe("unavailable");
  expect(planEvidenceHistory(original).map(r=>r.state)).toEqual(["unavailable","pass"]);
});

it("accepts an unambiguous whole-dollar RFQ without guessing at bundles or inferring permission", () => {
  inbound(1,"We need CSV cleanup. Our budget is A$49. Please reply by 2026-12-25.");
  inbound(2,"We need CSV cleanup and Excel formulas. Our budget is A$49. Please reply by 2026-12-25.");
  expect(sourcedOfferEvidence("msg-1",now)).toMatchObject({priceMinor:4900,commitmentAuthorized:false});
  expect(sourcedOfferEvidence("msg-2",now)).toBeUndefined();
});
