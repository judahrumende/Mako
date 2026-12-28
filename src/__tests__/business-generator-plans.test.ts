import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { planCommand, saveBusinessCopy } from "../commerce/business-copies.js";
import {
  backfillLegacyBusinessPlans, createBusinessPlan, listBusinessPlans, readBusinessPlan, readLegacyBusinessPlan,
} from "../commerce/business-plan-store.js";
import { businessPlanRow } from "../commerce/business-plans.js";
import { commercialTick } from "../commerce/commercial-cycle.js";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import { commercialMandate } from "../commerce/commercial-mandate.js";
import { composeOffer, generateOfferSample, resolveOfferContract, verifyOfferComposition } from "../commerce/offer-contract.js";
import { operationStore } from "../commerce/commercial-store.js";
import { readSales, withSales } from "../sales-store.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mako-private-plans-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const now = 1_790_000_000_000;
const suggestion = {
  workspaceId: "main", requestId: "suggestion-7", opportunityId: "op-7",
  templateId: "supplier-audit", internalName: "Pricewatch", buyer: "Independent wholesalers",
  problem: "Manual supplier price checks miss changes.", market: "Australia",
  exclusions: ["Live price lookups", "Excel workbooks"],
  sourceRefs: [{ findingId: "f-7", requestId: "buyer-7", observationId: "obs-7",
    evidenceRevision: 2, observedAt: now - 5000, validUntil: null }],
};

it("opens a sourced private proposal by stable link without creating a Business or starting trade", () => {
  expect(listBusinessPlans("main")).toEqual([]);
  expect(readdirSync(home)).toEqual([]);
  const plan = createBusinessPlan(suggestion, now);
  expect(plan.planId).toMatch(/^pl_/);
  expect(readBusinessPlan("main", plan.planId, 1)).toEqual(plan);
  expect(plan).toMatchObject({
    href: "/workspace?view=businesses&stage=private&plan=" + plan.planId,
    revision: 1, currentRevision: 1, templateId: "supplier-audit", admissionId: null,
    buyer: suggestion.buyer, problem: suggestion.problem, promise: "changed, added and missing prices with line evidence",
    exclusions: suggestion.exclusions, sourceRefs: suggestion.sourceRefs, claimKind: "hypothetical",
    economics: { priceMinor: 29900, currency: "AUD", directMinor: null, contributionMinor: null },
    sample: { available: false }, gaps: expect.arrayContaining(["Buyer demand unverified", "Contribution unverified"]),
    nextStep: "Verify buyer demand and the proposed price.",
  });
  expect(businessPlanRow(plan, now)).toMatchObject({
    name: "Pricewatch", stage: "private", businessId: null, takingOrders: false, managerId: null,
    tradingDays: null, sevenDayNet: null, decisionId: null,
  });
  expect(commercialMandate()).toBeUndefined();
  expect(commercialLaunchClock().launch).toBeNull();
  expect(readdirSync(home)).toEqual(["commercial-operation.db"]);
});

it("races two Chief submissions, then recovers the original receipt in a new process after lost acknowledgement", async () => {
  const run = async (command: string) => {
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      `import { createBusinessPlan, listBusinessPlans } from "./src/commerce/business-plan-store.ts";
       console.log(JSON.stringify(${command}));`], { env: { ...process.env, ARCHIPELAGO_HOME: home } });
    return JSON.parse(stdout);
  };
  const create = "createBusinessPlan(" + JSON.stringify(suggestion) + ")";
  const [first, second] = await Promise.all([run(create), run(create)]);
  expect(first).toEqual(second);
  expect(await run(create)).toEqual(first);
  expect(await run('listBusinessPlans("main")')).toEqual([first]);
  expect(() => createBusinessPlan({ ...suggestion, problem: "A different instruction" })).toThrow(/conflict/i);
  expect(readBusinessPlan("other", first.planId)).toBeNull();
  expect(listBusinessPlans("other")).toEqual([]);
}, 120_000);

it("pins generated steps to the saved revision and keeps simulated lookups separate from catalogue permission", () => {
  const composed = composeOffer("supplier-lookup");
  const plan = createBusinessPlan({ ...suggestion, ...composed }, now);
  expect(plan.offerId).not.toBe(plan.templateId);
  const contract = resolveOfferContract(plan)!;
  expect(contract).toMatchObject({ ...composed, offerId: plan.offerId, versionDigest: plan.versionDigest });
  expect(generateOfferSample(contract).simulatedDependencies).toEqual(["supplier.priceLookup.v1"]);
  expect(verifyOfferComposition(contract, now).state).toBe("hold");
  expect(resolveOfferContract({ ...plan, workspaceId: "other" })).toBeNull();
  expect(resolveOfferContract({ ...plan, versionDigest: "changed" })).toBeNull();
  expect(resolveOfferContract({ ...plan, revision: 2 })).toBeNull();
  vi.stubEnv("MAKO_DISABLE_OFFER_COMPOSITION", "1");
  expect(resolveOfferContract(plan)).toEqual(contract);
});

it("lets only an authorised Chief command create a private proposal, then inspect it after a local cycle with writes disabled", async () => {
  const command = { action: "investigate", id: "op-7", brand: "Pricewatch", template: "supplier-audit",
    audience: suggestion.buyer, market: "Australia", problem: suggestion.problem };
  const blocked = () => { throw Error("Stopped"); };
  expect(() => planCommand(command, blocked)).toThrow("Stopped");
  expect(listBusinessPlans("main")).toEqual([]);
  const plan = JSON.parse(planCommand(command, () => {}));
  expect(plan).toMatchObject({ authorId: "chief-of-staff", opportunityId: "op-7", workspaceId: "main" });
  await commercialTick(now);
  vi.stubEnv("MAKO_DISABLE_PLAN_WRITES", "1");
  expect(JSON.parse(planCommand({ action: "inspect", id: plan.planId }, blocked))).toEqual(plan);
  expect(() => planCommand({ ...command, id: "op-8" }, () => {})).toThrow(/disabled/i);
  expect(() => planCommand({ ...command, workspaceId: "other" }, () => {})).toThrow(/scope/i);
  expect(commercialLaunchClock().launch).toBeNull();
  expect(commercialMandate()).toBeUndefined();
}, 30_000);

it("links a legacy copy once by immutable source, preserving original bytes and withholding uncertain links", () => {
  const settings = { template: "supplier-audit", brand: "Legacy price desk", audience: "Grocers" };
  const copy = saveBusinessCopy(settings);
  const bytes = () => readSales(db => db.prepare("SELECT snapshot FROM business_copies WHERE id=?").pluck().get(copy.id));
  const original = bytes() as string;
  const snapshot = JSON.parse(original);
  expect(readLegacyBusinessPlan("main", copy.id)).toMatchObject({ copyId: copy.id, linked: false, snapshot });
  expect(backfillLegacyBusinessPlans()).toMatchObject({ linked: 1 });
  expect(backfillLegacyBusinessPlans()).toMatchObject({ linked: 0 });
  const plan = createBusinessPlan({ ...suggestion, internalName: settings.brand }, now);
  expect(plan.planId).not.toBe(copy.id);
  vi.stubEnv("MAKO_DISABLE_PLAN_WRITES", "1");
  expect(readLegacyBusinessPlan("main", copy.id)).toMatchObject({
    copyId: copy.id, linked: true, snapshot, businessId: null, trialId: null,
  });
  expect(readLegacyBusinessPlan("other", copy.id)).toBeNull();
  expect(readLegacyBusinessPlan("main", "missing")).toMatchObject({ status: "Original plan unavailable" });
  expect(bytes()).toEqual(original);
  expect(JSON.parse(planCommand({ action: "read", id: copy.id }, () => {})).plan).toEqual(snapshot);
});

it("rejects foreign or invalid finding references and keeps only scoped observation metadata", () => {
  const source = suggestion.sourceRefs[0];
  for (const patch of [{ workspaceId: "other" }, { evidenceRevision: 0 }, { observedAt: now + 1 }]) {
    expect(() => createBusinessPlan({ ...suggestion, sourceRefs: [{ ...source, ...patch }] }, now)).toThrow(/source/i);
  }
  const unsafe = { ...source, workspaceId: "main", rawDiscussion: "private discussion" };
  const saved = createBusinessPlan({ ...suggestion, sourceRefs: [unsafe] }, now);
  expect(readBusinessPlan("main", saved.planId)?.sourceRefs).toEqual([source]);
  expect(saved.findingRevisions).toEqual([{ findingId: "f-7", evidenceRevision: 2 }]);
});

it("reuses an open offer across cosmetic changes and keeps a distinct alternative in its original family", () => {
  const original = createBusinessPlan(suggestion, now);
  const renamed = { ...suggestion, requestId: "second", internalName: "Different name" };
  expect(createBusinessPlan(renamed, now + 1)).toEqual(original);
  const alternative = { ...suggestion, ...composeOffer("csv-comparison"), requestId: "alternative",
    alternativeOf: original.planId };
  expect(() => createBusinessPlan({ ...alternative, workspaceId: "foreign" }, now)).toThrow(/alternative/i);
  expect(() => createBusinessPlan({ ...alternative, familyId: "reset" }, now)).toThrow(/family/i);
  const other = createBusinessPlan(alternative, now + 2);
  expect(other.planId).not.toEqual(original.planId);
  expect(other.familyId).toEqual(original.familyId);
  expect(listBusinessPlans("main")).toEqual([other, original]);
  const contract = resolveOfferContract(other)!;
  expect(verifyOfferComposition(contract, now + 2).state).toBe("pass");
  expect(generateOfferSample(contract).simulatedDependencies).toEqual([]);
});

it("reports a verified demonstration separately from a missing workbook reader and live prices", () => {
  const demo = createBusinessPlan({ ...suggestion, ...composeOffer("supplier-lookup") }, now);
  expect(readBusinessPlan("main", demo.planId)?.sample).toMatchObject({
    available: true, simulatedDependencies: ["supplier.priceLookup.v1"],
    digest: generateOfferSample(resolveOfferContract(demo)!).digest,
  });
  const workbook = createBusinessPlan({ ...suggestion, ...composeOffer("workbook-lookup"), requestId: "workbook" }, now);
  expect(workbook.sample.available).toBe(false);
  expect(workbook.gaps.join(" ")).toMatch(/workbook-reader/);
});

it("links only the exact admitted portfolio copy and refuses conflicting trial evidence", () => {
  const copy = saveBusinessCopy({ template: "supplier-audit", brand: "Historical desk" });
  withSales(db => {
    const trial = db.prepare(`INSERT INTO demand_experiments(hypothesis,market,channel,startedAt,timeLimitMinutes)
      VALUES('historical','Worldwide','inbound',?,60)`).run(now);
    db.prepare("UPDATE business_copies SET experimentId=? WHERE id=?").run(trial.lastInsertRowid, copy.id);
    operationStore(true, op => {
      op.exec("CREATE TABLE portfolio_admissions(businessId TEXT,copyId TEXT,trial INTEGER,template TEXT)");
      op.prepare("INSERT INTO portfolio_admissions VALUES('business-1',?,?,'supplier-audit')").run(copy.id, trial.lastInsertRowid);
    });
  });
  backfillLegacyBusinessPlans();
  expect(readLegacyBusinessPlan("main", copy.id)?.businessId).toBe("business-1");
  operationStore(true, db => db.exec("UPDATE portfolio_admissions SET trial=999"));
  expect(readLegacyBusinessPlan("main", copy.id)).toMatchObject({ status: "Original plan unavailable", businessId: null });
});

it("saves the exact CSV cleanup service scope and keeps a composed proposal distinct", () => {
  const fixed = createBusinessPlan({ ...suggestion, templateId: "csv-cleanup" }, now);
  expect(readBusinessPlan("main", fixed.planId)).toMatchObject({
    offerId: "csv-cleanup", economics: { currency: "AUD", priceMinor: 4900 },
    promise: "Trim field edges, remove empty rows and exact duplicate rows, and escape formula-like cells in one CSV.",
    terms: "Comma-separated text with unique headers and at least one data row. Maximum 64 KiB.",
  });
  expect(resolveOfferContract(fixed)).toBeNull();
  const generated = createBusinessPlan({ ...suggestion, ...composeOffer("csv-cleanup"), requestId: "composed" }, now);
  expect(generated.offerId).not.toBe(fixed.offerId);
  expect(generated.economics.priceMinor).toBeNull();
  expect(verifyOfferComposition(resolveOfferContract(generated)!, now).state).toBe("pass");
});
