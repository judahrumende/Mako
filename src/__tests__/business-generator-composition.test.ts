import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  composeOffer, generateOfferSample, offerContractForPlan, resolveOfferContract,
  verifyOfferComposition, verifyOfferSample,
} from "../commerce/offer-contract.js";

import { allServices, fulfilService, services } from "../commerce/service-catalog.js";
import { catalogueRevision } from "../commerce/service-mandate.js";
import { matchService } from "../commerce/service-match.js";
import { serviceInput } from "../commerce/service-samples.js";

function proposal(kind: Parameters<typeof composeOffer>[0] = "csv-comparison") {
  return {
    ...composeOffer(kind), workspaceId: "local", planId: "plan-one", revision: 1,
    templateVersion: 1, versionDigest: "a".repeat(64), offerId: "generated-one",
    buyer: "Independent wholesalers",
  };
}

it("G03 produces a complete local comparison for the proposed audience, with signed changes in AUD cents", () => {
  const contract = offerContractForPlan(proposal());
  expect(contract.audience).toBe("Independent wholesalers");
  const sample = generateOfferSample(contract);
  expect(sample.mediaType).toBe("application/json");
  expect(sample.simulatedDependencies).toEqual([]);
  expect(sample.digest).toBe(createHash("sha256").update(sample.bytes).digest("hex"));
  expect(JSON.parse(sample.bytes.toString())).toEqual({
    label: "Demonstration data", currency: "AUD", unit: "each",
    changes: [
      { sku: "A1", beforeCents: 1325, afterCents: 1250, differenceCents: -75 },
      { sku: "B2", beforeCents: 90, afterCents: 105, differenceCents: 15 },
    ],
  });
});

it("checks the entire artifact independently, including its exact version, even if a wrong total has a fresh digest", () => {
  const contract = offerContractForPlan(proposal());
  const sample = generateOfferSample(contract);
  expect(verifyOfferComposition(contract)).toMatchObject({ state: "pass", evidenceRef: sample.digest });
  expect(verifyOfferSample(contract, sample)).toBe(true);
  const bytes = Buffer.from(sample.bytes.toString().replace("-75", "75"));
  expect(verifyOfferSample(contract, { ...sample, bytes, digest: createHash("sha256").update(bytes).digest("hex") })).toBe(false);
  const other = offerContractForPlan({ ...proposal(), buyer: "Other buyers", revision: 2, versionDigest: "b".repeat(64) });
  expect(verifyOfferSample(other, sample)).toBe(false);
  expect(verifyOfferSample(contract, { ...sample, mediaType: "text/html" })).toBe(false);
});

it.each([
  ["currency", { currency: "USD" }], ["denomination", { unit: "dollars/each" }],
  ["quantity", { unit: "cents/carton" }], ["rows", { maxRows: 999 }],
  ["type", { inputType: "xlsx" }], ["verifier", { verifierDigest: null }],
  ["build", { buildDigest: "old" }], ["cycle", { dependsOn: ["report"] }],
  ["unbounded expansion", { maxRows: Infinity }], ["undeclared operation", { operation: "send.mail" }],
  ["permission", { data: ["invoice", "email"] }], ["cost", { maxCost: null }],
  ["destination", { destination: "external" }], ["purpose", { purpose: "publish" }],
] as const)("rejects a mismatched %s before producing bytes", (_, patch) => {
  const plan = proposal();
  Object.assign(plan.steps[1], patch);
  const contract = offerContractForPlan(plan);
  expect(verifyOfferComposition(contract).state).toBe("hold");
  expect(() => generateOfferSample(contract)).toThrow();
});

it("identifies an unavailable dependency while retaining independent step results", () => {
  const plan = proposal();
  plan.steps[1].capabilityId = "missing-converter";
  const check = verifyOfferComposition(offerContractForPlan(plan));
  expect(check.state).toBe("hold");
  expect(check.reasons.join(" ")).toContain("missing-converter");
  expect(check.steps).toEqual([
    { stepId: "normalize", state: "pass" }, { stepId: "compare", state: "hold" },
    { stepId: "report", state: "blocked" },
  ]);
});

it("refuses an expanded promise, duplicate work and changes after binding", () => {
  const original = proposal();
  for (const plan of [
    { ...original, promise: "Check Excel workbooks" },
    { ...original, steps: [...original.steps, original.steps[0]] },
    { ...original, steps: [] },
  ]) expect(verifyOfferComposition(offerContractForPlan(plan)).state).toBe("hold");
  const contract = offerContractForPlan(original);
  contract.terms = "Payment due now.";
  expect(verifyOfferComposition(contract).state).toBe("hold");
});

it("G01 labels the simulated observation on the actual report and holds live supplier verification", () => {
  const contract = offerContractForPlan(proposal("supplier-lookup"));
  const sample = generateOfferSample(contract);
  expect(sample.simulatedDependencies).toEqual(["supplier.priceLookup.v1"]);
  expect(JSON.parse(sample.bytes.toString())).toMatchObject({
    label: "Demonstration data · Supplier prices simulated.",
    observedAt: "2026-12-21T00:00:00Z",
    changes: [{ sku: "A1", differenceCents: -75 }, { sku: "B2", differenceCents: 15 }],
  });
  expect(verifyOfferSample(contract, { ...sample, simulatedDependencies: [] })).toBe(false);
  expect(verifyOfferComposition(contract)).toMatchObject({ state: "hold", reasons: ["Live supplier prices are still unverified."] });
  expect(contract.steps.find(s => s.operation)).toMatchObject({ data: ["sku"], destination: "supplier" });
});

it("withholds the workbook sample until an independently supported reader exists, without substituting the CSV alternative", () => {
  const workbook = offerContractForPlan(proposal("workbook-lookup"));
  const check = verifyOfferComposition(workbook);
  expect(check.state).toBe("hold");
  expect(check.reasons.join(" ")).toMatch(/workbook/i);
  expect(() => generateOfferSample(workbook)).toThrow(/workbook/i);
  expect(verifyOfferComposition(offerContractForPlan(proposal())).state).toBe("pass");
});

it("resolves only the requested workspace and pinned version, preserving prior reads when new selection is off", () => {
  const saved = proposal();
  const { workspaceId, planId, revision, versionDigest } = saved;
  const ref = { workspaceId, planId, revision, versionDigest };
  const read = () => JSON.parse(JSON.stringify(saved));
  const original = resolveOfferContract(ref, read);
  expect(original).toMatchObject({ workspaceId, planId, revision, versionDigest, contractVersion: 1 });
  for (const patch of [{ workspaceId: "other" }, { planId: "elsewhere" }, { revision: 2 }, { versionDigest: "stale" }])
    expect(resolveOfferContract({ ...ref, ...patch }, read)).toBeNull();
  expect(resolveOfferContract(ref, () => null)).toBeNull();
  expect(() => composeOffer("csv-comparison", { selectionEnabled: false })).toThrow(/disabled/);
  expect(generateOfferSample(resolveOfferContract(ref, read)!).digest).toBe(generateOfferSample(original!).digest);
});

it("G03 adapts the approved cleanup method for a new audience without widening legacy approvals or text limits", () => {
  const contract = offerContractForPlan(proposal("csv-cleanup"));
  const sample = generateOfferSample(contract);
  expect(sample.mediaType).toBe("text/csv");
  expect(sample.bytes.toString()).toBe('"sku","price"\r\n"A","10"\r\n"B","20"\r\n');
  expect(sample.bytes.toString()).toBe(fulfilService("csv-cleanup", serviceInput("csv-cleanup")).content);
  expect(verifyOfferComposition(contract).state).toBe("pass");
  expect(catalogueRevision).toBe("ef6a649cc73c8a3207715aa9c48c6c2fda5e43ee42b91918ec898d28c3242373");
  expect(contract.steps[0]).toMatchObject({ catalogueRevision });
  for (const [approved, revision, size] of [
    [services, "315704381e136504228b56532d243469bc96c51a0735e1a99521606eb9e0ec84", 6],
    [allServices, catalogueRevision, 56],
  ] as const) {
    expect(createHash("sha256").update(JSON.stringify(approved)).digest("hex")).toBe(revision);
    expect(approved).toHaveLength(size);
    expect(approved.some(s => s.id === contract.offerId)).toBe(false);
    expect(matchService("clean CSV and compare XLSX", approved.map(s => s.id))).toBeUndefined();
  }
  expect(() => fulfilService("csv-cleanup", "sku,price\n" + "x".repeat(65536) + ",1")).toThrow("64 KiB");
  expect(() => fulfilService(contract.offerId, serviceInput("csv-cleanup"))).toThrow("Unsupported service");
});

it("retains verified step evidence and distinguishes the simulated lookup from a completed live check", () => {
  const contract = offerContractForPlan(proposal("supplier-lookup"));
  const sample = generateOfferSample(contract);
  expect(sample.steps.map(s => s.stepId)).toEqual(["normalize", "codes", "lookup", "compare", "report"]);
  expect(sample.steps[2]).toMatchObject({
    simulated: true, inputDigest: createHash("sha256").update('["B2","A1","C3"]').digest("hex"),
  });
  expect(sample.steps.at(-1)?.outputDigest).toBe(sample.digest);
  expect(verifyOfferComposition(contract).steps.find(s => s.stepId === "lookup")?.state).toBe("hold");
  sample.steps[2].inputDigest = sample.steps[0].inputDigest;
  expect(verifyOfferSample(contract, sample)).toBe(false);
});

it("rejects unsupported selectors and leaves unknown external cost unpriced and dependent live work blocked", () => {
  expect(() => composeOffer("not-supported" as never)).toThrow(/unsupported/i);
  const contract = offerContractForPlan(proposal("supplier-lookup"));
  expect(contract.steps.find(s => s.stepId === "lookup")?.maxCost).toBeNull();
  expect(verifyOfferComposition(contract).steps.slice(-2).map(s => s.state)).toEqual(["blocked", "blocked"]);
});
