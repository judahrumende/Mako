import { createHash } from "node:crypto";
import { auditOfferVersions } from "../sales-store.js";
import { allServices } from "./service-catalog.js";
import { businessTemplates, renderBusinessPlan } from "./business-templates.js";

export type Money = { currency: "AUD" | "USD"; amountMinor: number };
export type SourceRef = {
  findingId: string | null; requestId: string | null; observationId: string;
  evidenceRevision: number; observedAt: number; validUntil: number | null;
};
export type Step = {
  stepId: string; dependsOn: string[]; capabilityId: string; buildDigest: string | null;
  inputType: string; outputType: string; verifierDigest: string | null; maxCost: Money | null;
  operation: string | null; accessScope?: string; dataClassification?: string;
};
export type PlanRef = { workspaceId: string; planId: string; revision: number };
export type PlanCheck = {
  state: "pass" | "hold" | "unavailable"; reasons: string[]; checkedAt: number;
  validUntil: number | null; evidenceRef: string | null;
};
export type PlanRow = {
  planId: string | null; businessId: string | null; revision: number | null; name: string;
  stage: "private" | "eligible" | "operating" | "closed"; takingOrders: boolean | null;
  status: string; nextStep: string; managerId: string | null; decisionId: string | null;
  tradingDays: number | null; sevenDayNet: Money | null; checkedAt: number | null;
  availability: "current" | "stale" | "unavailable";
};

export type PlanEconomics = {
  currency: Money["currency"]; priceMinor: number | null; directMinor: number | null;
  sharedWeeklyMinor: number | null; acquisitionMinor: number | null; acquisitionIncluded: boolean | null;
  capacityWeekly: number | null; expectedOrders: number | null; downsideMinor: number | null;
  maxLossMinor: number | null; contributionMinor: number | null; fxRef: string | null;
};
export type BusinessPlan = PlanRef & {
  familyId: string; opportunityId: string; alternativeOf: string | null;
  currentRevision: number; controlRevision: number; control: "running" | "paused" | "parked" | "excluded";
  resumeAt: number | null; reason: string | null; createdAt: number; updatedAt: number;
  admissionId: string | null; parentRevision: number | null; templateId: string; templateVersion: number;
  offerId: string; versionDigest: string; internalName: string; buyer: string; market: string;
  problem: string; promise: string; exclusions: string[]; terms: string; sourceRefs: SourceRef[];
  findingRevisions: { findingId: string; evidenceRevision: number }[];
  steps: Step[]; economics: PlanEconomics; stopRule: string; authorId: string;
  claimKind: "hypothetical";
  sample: { available: false; reason: string } | {
    available: true; digest: string; contractDigest: string; mediaType: string; simulatedDependencies: string[];
  };
  gaps: string[]; nextStep: string; href: string;
};
export type CreateBusinessPlanInput = {
  workspaceId: string; requestId: string; opportunityId: string; templateId: string;
  internalName: string; problem: string; buyer?: string; market?: string; promise?: string;
  exclusions?: string[]; terms?: string; sourceRefs?: (SourceRef & { workspaceId?: string })[];
  familyId?: string; alternativeOf?: string | null; steps?: Step[]; economics?: Partial<PlanEconomics>;
  gaps?: string[]; nextStep?: string; authorId?: string; stopRule?: string;
};

export function planDigest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v)).digest("hex");
}

function reference(value: string) {
  return typeof value === "string" && /^[^\s\x00-\x1f\x7f]{1,256}$/.test(value);
}

export function privateProposal(input: CreateBusinessPlanInput, planId: string, now: number): BusinessPlan {
  if (![input.workspaceId, input.requestId, input.opportunityId].every(reference) ||
      !Number.isSafeInteger(now) || now < 0 || typeof input.problem !== "string" ||
      !input.problem.trim() || input.problem.length > 2000 || (input.sourceRefs?.length ?? 0) > 100)
    throw Error("Invalid Business plan scope or problem.");
  const template = businessTemplates.find(t => t.id === input.templateId);
  if (!template) throw Error("Unknown Business template.");
  const draft = renderBusinessPlan({ template: template.id, brand: input.internalName,
    audience: input.buyer, market: input.market });
  const generated = !!input.steps?.length || !!input.promise || !!input.terms;
  const service = allServices.find(service => service.id === template.id);
  const price = template.id === "supplier-audit" ? auditOfferVersions.standard.amountCents
    : service?.priceCents ?? null;
  const sourceRefs = (input.sourceRefs ?? []).map(source => {
    const { findingId, requestId, observationId, observedAt, validUntil, evidenceRevision } = source;
    if ((source.workspaceId !== undefined && source.workspaceId !== input.workspaceId) ||
        !reference(observationId) || (findingId !== null && !reference(findingId)) ||
        (requestId !== null && !reference(requestId)) ||
        !Number.isSafeInteger(evidenceRevision) || evidenceRevision < 1 ||
        !Number.isSafeInteger(observedAt) || observedAt < 0 || observedAt > now ||
        (validUntil !== null && (!Number.isSafeInteger(validUntil) || validUntil <= observedAt)))
      throw Error("Invalid or out-of-scope plan source.");
    return { findingId, requestId, observationId, observedAt, validUntil, evidenceRevision };
  });
  const contract = {
    templateId: template.id, templateVersion: draft.version, offerId: generated ? "generated_" + planId : template.id,
    buyer: draft.audience, market: draft.market, promise: input.promise ?? service?.scope ?? template.output,
    exclusions: input.exclusions ?? [], terms: input.terms ?? draft.terms, steps: input.steps ?? [],
    economics: {
      currency: "AUD" as const, priceMinor: generated || input.economics?.currency === "USD" ? null : price,
      directMinor: null, sharedWeeklyMinor: null, acquisitionMinor: null, acquisitionIncluded: null,
      capacityWeekly: null, expectedOrders: null, downsideMinor: null, maxLossMinor: null,
      contributionMinor: null, fxRef: null, ...input.economics,
    },
  };
  return {
    ...contract, versionDigest: planDigest(contract), workspaceId: input.workspaceId, planId,
    href: "/workspace?view=businesses&stage=private&plan=" + planId,
    familyId: input.familyId ?? "family_" + planDigest([input.workspaceId, input.opportunityId]),
    opportunityId: input.opportunityId, alternativeOf: input.alternativeOf ?? null,
    currentRevision: 1, revision: 1, parentRevision: null, controlRevision: 1, control: "running",
    resumeAt: null, reason: null, admissionId: null, createdAt: now, updatedAt: now,
    internalName: draft.brand, problem: input.problem, sourceRefs,
    findingRevisions: sourceRefs.flatMap(s => s.findingId ? [{ findingId: s.findingId, evidenceRevision: s.evidenceRevision }] : []),
    stopRule: input.stopRule ?? draft.plans.D.when, authorId: input.authorId ?? "chief-of-staff",
    claimKind: "hypothetical", sample: { available: false, reason: "No verified sample for this proposal." },
    gaps: [...(input.gaps ?? []), "Buyer demand unverified", "Contribution unverified", "Delivery unverified"],
    nextStep: input.nextStep ?? "Verify buyer demand and the proposed price.",
  };
}

// Private records never imply admission. The portfolio owns operating facts.
export function businessPlanRow(plan: BusinessPlan, now: number): PlanRow {
  return {
    planId: plan.planId, businessId: null, revision: plan.revision, name: plan.internalName,
    stage: "private", takingOrders: false, managerId: null, decisionId: null, tradingDays: null,
    sevenDayNet: null, checkedAt: now, availability: "current",
    status: plan.reason ?? (plan.control === "running" ? plan.gaps[0] : plan.control),
    nextStep: plan.nextStep,
  };
}
