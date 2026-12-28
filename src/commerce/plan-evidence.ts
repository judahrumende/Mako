import type Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { readSales } from "../sales-store.js";
import { operationStore } from "./commercial-store.js";
import { businessPlanWorkspaceId, readBusinessPlanIn } from "./business-plan-store.js";
import { planDigest, type BusinessPlan, type PlanCheck, type PlanRef } from "./business-plans.js";
import { renderBusinessPlan } from "./business-templates.js";
import { reviewPlanDemand, type DemandRoute, type DemandObservation } from "./demand-businesses.js";
import { sourcedOfferEvidenceIn } from "./offer-review-evidence.js";
import { allServices } from "./service-catalog.js";

type DB = Database.Database;
function currentOffer(db:DB, ref:PlanRef) {
  if (ref.workspaceId !== businessPlanWorkspaceId() || !exists(db,"business_plans")) return null;
  const plan = readBusinessPlanIn(db, ...scope(ref));
  return plan && plan.currentRevision === ref.revision && plan.revision === ref.revision &&
    plan.workspaceId === ref.workspaceId && plan.planId === ref.planId ? plan : null;
}
type Assessment = ReturnType<typeof reviewPlanDemand>;
export type PlanDemand = PlanCheck & Omit<Assessment, "state"|"route"> & {
  route:DemandRoute|null; versionDigest:string|null; nextStep:string; uncertainty:string;
};
type RecordInput = {ref:PlanRef; versionDigest:string; route:DemandRoute};
const enabled = () => process.env.MAKO_DISABLE_PLAN_EVIDENCE !== "1";
const exists = (db:DB, table:string) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(table);
const scope = (ref:PlanRef) => [ref.workspaceId,ref.planId,ref.revision] as const;
const uncertainty = "Demand does not establish buyer acceptance, contact permission, delivery capacity or authority to trade.";

// Sales can establish an exact catalogue request. It cannot attest a Radar
// finding revision, a changed promise, or the scope of a generated capability.
function salesSources(plan:BusinessPlan, now:number):{observations:DemandObservation[]; reason?:string} {
  const hold = (reason:string) => ({observations:[],reason});
  if (plan.economics.priceMinor === null) return hold("Verify the proposed price and currency.");
  if (plan.offerId !== plan.templateId || plan.steps.length)
    return hold("Verify the generated offer contract and requests for that exact version.");
  const service = allServices.find(s => s.id === plan.offerId);
  if (!service) return hold("Verify the scope of this offer against a supported service.");
  if (plan.economics.priceMinor !== service.priceCents || plan.economics.currency !== "AUD")
    return hold("Check the exact catalogue price and currency.");
  const draft = renderBusinessPlan({template:service.id, brand:plan.internalName});
  if (plan.templateVersion !== draft.version || plan.market !== draft.market ||
      plan.terms !== draft.terms || plan.promise !== service.scope || plan.exclusions.length)
    return hold("Check the catalogue scope, market, terms and exclusions.");
  if (plan.sourceRefs.some(s => s.findingId))
    return hold("Verify the current finding revision against the original requests.");
  if (!plan.sourceRefs.length) return hold("Find a dated, attributable buyer request.");
  let audienceMismatch = false;
  const observations = readSales(db => plan.sourceRefs.flatMap(ref => {
    if (ref.evidenceRevision !== 1 || !ref.requestId) return [];
    const row = sourcedOfferEvidenceIn(db, ref.observationId, now);
    if (!row || row.serviceId !== service.id || row.requestId !== ref.requestId ||
        row.observedAt !== ref.observedAt) return [];
    if (plan.buyer !== draft.audience && plan.buyer !== row.organization) {
      audienceMismatch = true;
      return [];
    }
    return [{ ...ref, kind:"request" as const, originalId:row.observationId,
      source:row.source, buyer:row.organization, buyerId:row.organizationId,
      firstPartyHost:new URL(row.source).hostname.replace(/^www\./,""),
      versionDigest:plan.versionDigest, priceMinor:row.priceMinor, currency:"AUD" as const,
      validUntil:Math.min(row.validUntil,ref.validUntil ?? Infinity), responseRoute:row.responseRoute,
      channel:"inbound" as const }];
  }));
  if (!observations) throw Error("Sales is unavailable.");
  return audienceMismatch ? {observations, reason:"Verify the audience against the attributed organisation."} : {observations};
}

function assess(plan:BusinessPlan, route:DemandRoute, now:number) {
  let resolved:ReturnType<typeof salesSources>;
  try {
    resolved = salesSources(plan,now);
  } catch {
    const result = missing(now,"The original Sales evidence is unavailable. Recheck that source.");
    result.route = route;
    result.versionDigest = plan.versionDigest;
    return {result,inputDigest:planDigest([plan.versionDigest,route,result.state])};
  }
  const {observations, reason} = resolved;
  // Existing communication grants require an operating Business and seller.
  // No pre-admission acquisition authority is available for a private plan.
  const review = reviewPlanDemand({workspaceId:plan.workspaceId,planId:plan.planId,revision:plan.revision,
    versionDigest:plan.versionDigest, currency:plan.economics.currency,
    priceMinor:plan.economics.priceMinor}, route, observations, now);
  if (reason) {
    review.state = "hold";
    review.reasons.unshift(reason);
  }
  const inputDigest = planDigest([plan.versionDigest, route, observations, review.state, review.reasons]);
  const result:PlanDemand = {...review, versionDigest:plan.versionDigest, evidenceRef:null, uncertainty,
    nextStep:review.reasons[0] ?? "Recheck the exact sources and permissions before use."};
  return {result, inputDigest};
}

function missing(now:number, reason:string, state:"hold"|"unavailable" = "unavailable"):PlanDemand {
  return {state, reasons:[reason], checkedAt:now, validUntil:null, evidenceRef:null, versionDigest:null,
    buyerCount:0, requestBuyerCount:0, requestId:null, sources:[], route:null, commitmentAuthorized:false,
    nextStep:reason, uncertainty};
}
type Snapshot = {assessment:string; inputDigest:string};
function history(db:DB, ref:PlanRef, limit:number) {
  if (!exists(db,"plan_demand_assessments")) return [];
  return db.prepare<[string,string,number,number],Snapshot>(`SELECT assessment,inputDigest FROM plan_demand_assessments
    WHERE workspaceId=? AND planId=? AND revision=? ORDER BY id DESC LIMIT ?`).all(...scope(ref),limit);
}

export function planEvidenceHistory(ref:PlanRef):PlanDemand[] {
  if (ref.workspaceId !== businessPlanWorkspaceId() || !existsSync(join(fleetDirectory(),"commercial-operation.db"))) return [];
  return operationStore(false,db => history(db,ref,20).map(row => JSON.parse(row.assessment)));
}

export function recordPlanEvidence({ref, versionDigest, route}:RecordInput, now=Date.now()):PlanDemand {
  if (!enabled()) return missing(now,"Automated evidence admission is disabled.","hold");
  if (!Number.isSafeInteger(now) || now <= 0 || !["direct","repeated","public-trial"].includes(route))
    throw Error("Choose a current demand route and review time.");
  return operationStore(true,db => db.transaction(() => {
    const plan = currentOffer(db,ref);
    if (!plan || plan.versionDigest !== versionDigest)
      throw Error("Review the current plan revision.");
    db.exec(`CREATE TABLE IF NOT EXISTS plan_demand_assessments(
      id INTEGER PRIMARY KEY, workspaceId TEXT NOT NULL, planId TEXT NOT NULL, revision INTEGER NOT NULL,
      inputDigest TEXT NOT NULL, assessment TEXT NOT NULL, lastCheck INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS plan_demand_scope ON plan_demand_assessments(workspaceId,planId,revision,id DESC)`);
    const {result,inputDigest} = assess(plan, route, now);
    const prior = history(db,ref,1)[0];
    const previous:PlanDemand|undefined = prior && JSON.parse(prior.assessment);
    if (previous && previous.checkedAt > now) throw Error("A newer demand review already exists.");
    if (previous && prior.inputDigest === inputDigest) {
      db.prepare(`UPDATE plan_demand_assessments SET lastCheck=? WHERE id=(SELECT max(id) FROM plan_demand_assessments
        WHERE workspaceId=? AND planId=? AND revision=?)`).run(now,...scope(ref));
      return previous;
    }
    result.evidenceRef = planDigest([scope(ref),inputDigest,previous?.evidenceRef,now]);
    db.prepare(`INSERT INTO plan_demand_assessments(workspaceId,planId,revision,inputDigest,assessment,lastCheck)
      VALUES(?,?,?,?,?,?)`).run(...scope(ref),inputDigest,JSON.stringify(result),now);
    return result;
  }).immediate());
}

export function readPlanDemand(ref:PlanRef, now=Date.now()):PlanDemand {
  if (!Number.isSafeInteger(now) || now <= 0 || !existsSync(join(fleetDirectory(),"commercial-operation.db")))
    return missing(now,"Plan evidence is unavailable.");
  try {
    return operationStore(false,db => db.transaction(() => {
      const plan = currentOffer(db,ref);
      if (!plan) return missing(now,"Check the current plan revision.");
      const prior = history(db,ref,1)[0];
      if (!prior) return missing(now,"Review the original buyer evidence.","hold");
      const saved:PlanDemand = JSON.parse(prior.assessment);
      if (!saved.route || saved.checkedAt > now || saved.versionDigest !== plan.versionDigest)
        return missing(now,"Recheck the exact offer and source version.","hold");
      const {result,inputDigest} = assess(plan,saved.route,now);
      if (result.state === "unavailable") return result;
      if (!enabled() || prior.inputDigest !== inputDigest) {
        const reason = enabled() ? "Recheck changed or expired buyer evidence." : "Automated evidence admission is disabled.";
        result.state = "hold";
        result.reasons.unshift(reason);
        result.nextStep = reason;
        return result;
      }
      return {...result, evidenceRef:saved.evidenceRef};
    })());
  } catch { return missing(now,"The demand source could not be checked."); }
}

// The existing Chief offer sweep owns scheduling. Prioritise unreviewed plans,
// then rotate by the last check. Never infer a public trial from one request.
export function refreshPlanEvidence(now:number) {
  if (!enabled() || !existsSync(join(fleetDirectory(),"commercial-operation.db"))) return;
  const batch = operationStore(false,db => {
    if (!exists(db,"business_plans") || !exists(db,"business_plan_revisions")) return [];
    const due = exists(db,"plan_demand_assessments") ?
      "(SELECT max(lastCheck) FROM plan_demand_assessments a WHERE a.workspaceId=p.workspaceId AND a.planId=p.planId AND a.revision=p.currentRevision)"
      : "NULL";
    return db.prepare<[string],{snapshot:string}>(`SELECT r.snapshot FROM business_plans p JOIN business_plan_revisions r
      ON r.workspaceId=p.workspaceId AND r.planId=p.planId AND r.revision=p.currentRevision
      WHERE p.workspaceId=? AND p.control='running' AND p.admissionId IS NULL
      ORDER BY ${due},p.updatedAt,p.planId LIMIT 25`).all(businessPlanWorkspaceId());
  });
  let unavailable = 0;
  for (const {snapshot} of batch) {
    try {
      const plan:BusinessPlan = JSON.parse(snapshot);
      const route = plan.sourceRefs.some(s => s.findingId) ? "public-trial" :
        plan.sourceRefs.length === 1 ? "direct" : "repeated";
      const check = recordPlanEvidence({ref:plan, versionDigest:plan.versionDigest, route},now);
      if (check.state === "unavailable") unavailable++;
    } catch {
      // A superseded or unreadable revision cannot stop unrelated reviews.
      // readPlanDemand independently resolves the current plan before use.
      unavailable++;
    }
  }
  return {reviewed:batch.length-unavailable, unavailable};
}
