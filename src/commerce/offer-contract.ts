import { readBusinessPlan } from "./business-plan-store.js";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { compareOrderCatalog } from "../skills/catalog-report.js";
import { csvCleanupMaxDataRows, fulfilService, services, verifyService } from "./service-catalog.js";
import { catalogueRevision } from "./service-mandate.js";
import { serviceInput } from "./service-samples.js";
import { normalizeExport } from "../skills/supplier-export.js";

const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const offerKinds = ["csv-cleanup", "csv-comparison", "supplier-lookup", "workbook-lookup"] as const;
export type OfferKind = typeof offerKinds[number];
const limits = { maxRows: 1000, maxInputBytes: 256 * 1024, maxOutputBytes: 1024 * 1024 };
const units = { currency: "AUD", unit: "cents/each" };
const cleanupLimits = { maxRows: csvCleanupMaxDataRows, maxInputBytes: 65536, maxOutputBytes: 262144 };
const cleanupUnits = { currency: null, unit: "text" };
function policy(kind: OfferKind) {
  const cleanup = kind === "csv-cleanup";
  return {
    limits: { ...(cleanup ? cleanupLimits : limits) },
    units: { ...(cleanup ? cleanupUnits : units) },
    verifierDigest: digest(kind + "/worked-example/v1"),
    data: cleanup ? ["csv-fields"] : ["sku", "unit_price"],
  };
}

// This is a closed, ordered set of reviewed local transforms. No caller-
// supplied handler, destination or implicit conversion can be dispatched.
function step(stepId: string, capabilityId: string, dependsOn: string[], inputType: string,
              outputType: string, purpose: string, data: string[], operation: string | null = null) {
  const cleanup = capabilityId === "csv-cleanup";
  const spec = {
    stepId, capabilityId, dependsOn, inputType, outputType, purpose, data,
    ...(cleanup ? cleanupUnits : units), ...(cleanup ? cleanupLimits : limits),
    destination: operation ? "supplier" : "local", operation,
    accessScope: operation ? "supplier.priceLookup.v1" : "order-only",
    dataClassification: operation ? "product-codes" : "private",
    maxCost: operation ? null : { currency: "AUD" as const, amountMinor: 0 },
  };
  return { ...spec, buildDigest: digest(JSON.stringify([capabilityId, "v1", spec])),
    verifierDigest: digest(capabilityId + "/check/v1") };
}

const lookupOperation = "supplier.priceLookup.v1";

export function composeOffer(kind: OfferKind, { selectionEnabled = true } = {}) {
  if (!selectionEnabled || process.env.MAKO_DISABLE_OFFER_COMPOSITION === "1")
    throw Error("Selection of new generated offers is disabled.");
  if (!offerKinds.includes(kind)) throw Error("Unsupported offer method.");
  return manifest(kind);
}

function manifest(kind: OfferKind) {
  if (kind === "csv-cleanup") {
    const service = services.find(s => s.id === kind)!;
    return {
      templateId: service.id, promise: service.scope,
      terms: `One CSV within one business day. Maximum 64 KiB and ${csvCleanupMaxDataRows.toLocaleString("en-AU")} data rows.`,
      exclusions: ["Excel workbooks", "Price comparisons"],
      steps: [{ ...step("cleanup", kind, [], "text/csv", "text/csv", service.scope, ["csv-fields"]),
        catalogueRevision }],
    };
  }
  const lookup = kind !== "csv-comparison";
  const workbook = kind === "workbook-lookup";
  const source = workbook ? "Excel workbook" : "CSV price list";
  return {
    templateId: "supplier-audit",
    promise: lookup
      ? `Compare one ${source} against current supplier prices and return a JSON report of changes in AUD cents per item.`
      : "Compare two supplied CSV price lists and return a JSON report of changes in AUD cents per item.",
    terms: "Up to 1,000 rows per list. One report within one business day.",
    exclusions: lookup ? ["Unmatched products"] : ["Workbook files", "Live supplier prices"],
    steps: [
      ...(workbook ? [{ ...step("workbook", "workbook-reader", [], "xlsx", "rows/aud-dollars",
        "Read workbook prices", ["sku", "unit_price"]), buildDigest: null, verifierDigest: null }] : []),
      step("normalize", "csv-normalizer", workbook ? ["workbook"] : [],
        workbook ? "rows/aud-dollars" : lookup ? "csv/aud-dollars" : "csv-pair/aud-dollars",
        lookup ? "prices/aud-cents" : "price-pair/aud-cents", "Normalise price lists", ["sku", "unit_price"]),
      ...(lookup ? [
        step("codes", "product-codes", ["normalize"], "prices/aud-cents", "sku-list", "Select product codes", ["sku"]),
        step("lookup", "supplier-lookup", ["codes"], "sku-list", "prices/aud-cents",
          "Look up current supplier prices", ["sku"], lookupOperation),
      ] : []),
      step("compare", "price-comparison", lookup ? ["normalize", "lookup"] : ["normalize"],
        "price-pair/aud-cents", "changes/aud-cents", "Compare like items", ["sku", "beforeCents", "afterCents"]),
      step("report", "report-builder", ["compare"], "changes/aud-cents", "application/json",
        "Report signed changes", ["sku", "beforeCents", "afterCents", "differenceCents"]),
    ],
  };
}

type OfferRef = { workspaceId: string; planId: string; revision: number; versionDigest?: string };
type Proposal = Omit<ReturnType<typeof composeOffer>, "steps"> & {
  steps: {
    stepId: string; capabilityId: string; dependsOn: string[]; inputType: string; outputType: string;
    buildDigest: string | null; verifierDigest: string | null; operation: string | null;
    maxCost: { currency: "AUD" | "USD"; amountMinor: number } | null;
    accessScope?: string; dataClassification?: string; purpose?: string; data?: string[]; destination?: string; currency?: string | null; unit?: string;
    maxRows?: number; maxInputBytes?: number; maxOutputBytes?: number;
  }[];
  workspaceId: string; planId: string; revision: number; templateVersion: number;
  offerId: string; versionDigest: string; buyer: string;
};

export function offerContractForPlan(plan: Proposal) {
  const { workspaceId, planId, revision, templateId, templateVersion, offerId, versionDigest,
    buyer, promise, terms, exclusions, steps } = plan;
  const kind: OfferKind = templateId === "csv-cleanup" ? "csv-cleanup"
    : steps.some(s => s.stepId === "workbook") ? "workbook-lookup"
    : steps.some(s => s.stepId === "lookup") ? "supplier-lookup" : "csv-comparison";
  const binding = { contractVersion: 1 as const, workspaceId, planId, revision, templateId, templateVersion, offerId, versionDigest,
    audience: buyer, promise, terms, exclusions, steps, kind,
    ...policy(kind) };
  return { ...binding, contractDigest: digest(JSON.stringify(binding)) };
}
export type OfferContract = ReturnType<typeof offerContractForPlan>;

type PlanReader = (workspaceId: string, planId: string, revision: number) => Proposal | null;

// A pinned historical read does not select a new offer or confer authority.
export function resolveOfferContract(ref: OfferRef, read: PlanReader = readBusinessPlan): OfferContract | null {
  const plan = read(ref.workspaceId, ref.planId, ref.revision);
  if (!plan || !plan.steps.length || plan.offerId === plan.templateId || plan.workspaceId !== ref.workspaceId || plan.planId !== ref.planId
      || plan.revision !== ref.revision || (ref.versionDigest !== undefined && plan.versionDigest !== ref.versionDigest))
    return null;
  return offerContractForPlan(plan);
}

type StepCheck = { stepId: string; state: "pass" | "hold" | "blocked" };

function inspect(contract: OfferContract) {
  const { contractDigest, ...binding } = contract;
  if (!offerKinds.includes(contract.kind)) return { reasons: ["Unsupported offer method."], steps: [] as StepCheck[] };
  const expected = manifest(contract.kind);
  const scope = policy(contract.kind);
  const reasons: string[] = [];
  const steps: StepCheck[] = [];
  if (contract.contractVersion !== 1 || contract.steps.length !== expected.steps.length || contract.templateId !== expected.templateId
      || contract.templateVersion !== 1 || contract.promise !== expected.promise || contract.terms !== expected.terms
      || !isDeepStrictEqual(contract.exclusions, expected.exclusions)
      || !isDeepStrictEqual(contract.limits, scope.limits) || !isDeepStrictEqual(contract.units, scope.units)
      || !isDeepStrictEqual(contract.data, scope.data) || contract.verifierDigest !== scope.verifierDigest
      || ![contract.workspaceId, contract.planId, contract.versionDigest, contract.audience, contract.offerId].every(s => s?.trim())
      || !Number.isSafeInteger(contract.revision) || contract.revision < 1 || digest(JSON.stringify(binding)) !== contractDigest)
    reasons.push("The exact proposal, limits or verification binding changed.");

  // Exact manifest equality checks every edge, including version pins,
  // dependency order, fan-out, units, cost, data scope and side effects.
  for (const [index, required] of expected.steps.entries()) {
    const actual = contract.steps[index];
    const blocked = required.dependsOn.some(id => !steps.some(s => s.stepId === id && s.state === "pass"));
    const matches = required.buildDigest && required.verifierDigest && isDeepStrictEqual(actual, required);
    if (!matches) reasons.push(`Missing or incompatible capability: ${actual?.capabilityId ?? required.capabilityId} (${required.stepId}).`);
    steps.push({ stepId: required.stepId, state: !matches ? "hold" : blocked ? "blocked" : "pass" });
  }
  return { reasons, steps };
}

// Only the three synthetic product codes cross the simulated boundary.
function simulatedPrices(codes: string[]) {
  const prices = new Map([["A1", 1250], ["B2", 105], ["C3", 100]]);
  return JSON.stringify(Object.fromEntries(codes.map(code => [code, prices.get(code)])));
}

const originalCsv = "sku,unit_price\nB2,0.90\nA1,13.25\nC3,1";
const revisedCsv = "sku,unit_price\nA1,12.50\nB2,1.05\nC3,1.00";

function evidence(stepId: string, input: string, output: string | Buffer, simulated = false) {
  return { stepId, inputDigest: digest(input), outputDigest: digest(output), simulated };
}

function comparisonEvidence(before: string, after: string, codes: string | null, changes: string, bytes: Buffer) {
  const pair = JSON.stringify([before, after]);
  return [
    ...(codes === null
      ? [evidence("normalize", JSON.stringify([originalCsv, revisedCsv]), pair)]
      : [evidence("normalize", originalCsv, before), evidence("codes", before, codes),
         evidence("lookup", codes, after, true)]),
    evidence("compare", pair, changes), evidence("report", changes, bytes),
  ];
}

function renderSample(contract: OfferContract) {
  if (contract.kind === "csv-cleanup") {
    const input = serviceInput(contract.kind);
    const file = fulfilService(contract.kind, input);
    if (!verifyService(contract.kind, input, file)) throw Error("CSV verification failed.");
    const bytes = Buffer.from(file.content);
    return { bytes, contractDigest: contract.contractDigest, mediaType: file.mime, digest: digest(bytes),
      steps: [evidence("cleanup", input, bytes)], simulatedDependencies: [] as string[] };
  }
  const before = normalizeExport(originalCsv, "Old file", "AUD");
  const lookup = contract.kind === "supplier-lookup";
  const codes = lookup ? Object.keys(JSON.parse(before)) : null;
  const after = codes ? simulatedPrices(codes)
    : normalizeExport(revisedCsv, "New file", "AUD");
  const comparison = compareOrderCatalog(before, after, "AUD");
  const changes = [...comparison.expected].map(([sku, change]) => ({
    sku, ...change, differenceCents: (change.afterCents ?? 0) - (change.beforeCents ?? 0),
  }));
  const bytes = Buffer.from(JSON.stringify({
    ...(lookup ? { label: "Demonstration data · Supplier prices simulated.", observedAt: "2026-12-21T00:00:00Z" }
      : { label: "Demonstration data" }), currency: "AUD", unit: "each", changes }));
  return { bytes, contractDigest: contract.contractDigest, mediaType: "application/json", digest: digest(bytes),
    steps: comparisonEvidence(before, after, codes ? JSON.stringify(codes) : null, comparison.artifact, bytes),
    simulatedDependencies: lookup ? [lookupOperation] : [] };
}

export type OfferSample = ReturnType<typeof renderSample>;

// Worked independently of the normaliser, comparison and report builder.
// A1 fell by 75 cents, B2 rose by 15, and unchanged C3 must be omitted.
export function verifyOfferSample(contract: OfferContract, sample: OfferSample): boolean {
  if (inspect(contract).reasons.length || !Buffer.isBuffer(sample.bytes)
      || sample.bytes.length > contract.limits.maxOutputBytes || sample.contractDigest !== contract.contractDigest
      || digest(sample.bytes) !== sample.digest) return false;
  if (contract.kind === "csv-cleanup") {
    return sample.mediaType === "text/csv" && isDeepStrictEqual(sample.simulatedDependencies, [])
      && isDeepStrictEqual(sample.steps, [evidence("cleanup", serviceInput("csv-cleanup"), sample.bytes)])
      && sample.bytes.equals(Buffer.from('"sku","price"\r\n"A","10"\r\n"B","20"\r\n'));
  }
  const simulated = contract.kind === "supplier-lookup";
  const expected = {
    ...(simulated ? { label: "Demonstration data · Supplier prices simulated.", observedAt: "2026-12-21T00:00:00Z" }
      : { label: "Demonstration data" }), currency: "AUD", unit: "each",
    changes: [
      { sku: "A1", beforeCents: 1325, afterCents: 1250, differenceCents: -75 },
      { sku: "B2", beforeCents: 90, afterCents: 105, differenceCents: 15 },
    ],
  };
  const expectedSteps = comparisonEvidence(
    '{"B2":90,"A1":1325,"C3":100}',
    simulated ? '{"B2":105,"A1":1250,"C3":100}' : '{"A1":1250,"B2":105,"C3":100}',
    simulated ? '["B2","A1","C3"]' : null,
    '[{"sku":"A1","beforeCents":1325,"afterCents":1250},{"sku":"B2","beforeCents":90,"afterCents":105}]',
    sample.bytes,
  );
  return sample.mediaType === "application/json" && isDeepStrictEqual(sample.steps, expectedSteps)
    && isDeepStrictEqual(sample.simulatedDependencies, simulated ? [lookupOperation] : [])
    && sample.bytes.equals(Buffer.from(JSON.stringify(expected)));
}

export function generateOfferSample(contract: OfferContract): OfferSample {
  const { reasons } = inspect(contract);
  if (reasons.length) throw Error(reasons.join(" "));
  const sample = renderSample(contract);
  if (!verifyOfferSample(contract, sample)) throw Error("The complete demonstration failed verification.");
  return sample;
}

export function verifyOfferComposition(contract: OfferContract, checkedAt = Date.now()) {
  const { reasons, steps } = inspect(contract);
  const check = { workspaceId: contract.workspaceId, planId: contract.planId, revision: contract.revision,
    steps, reasons, checkedAt, validUntil: null, contractDigest: contract.contractDigest,
    versionDigest: contract.versionDigest };
  if (!reasons.length) {
    try {
      const sample = generateOfferSample(contract);
      if (!sample.simulatedDependencies.length)
        return { ...check, state: "pass" as const, evidenceRef: sample.digest };
      for (const step of steps) {
        if (step.stepId === "lookup") step.state = "hold";
        if (step.stepId === "compare" || step.stepId === "report") step.state = "blocked";
      }
      reasons.push("Live supplier prices are still unverified.");
    } catch {
      reasons.push("Sample verification failed.");
    }
  }
  return { ...check, state: "hold" as const, evidenceRef: null };
}
