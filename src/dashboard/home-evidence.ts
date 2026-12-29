/** Read-only Home projections over already recorded, scoped evidence. */

export type EvidenceAvailability = "complete" | "partial" | "unavailable";

export interface EvidenceRead<T> {
  availability: EvidenceAvailability;
  observedAt: number | null;
  /** Stable source revision or observation position for pagination/replay checks. */
  revision: string | null;
  value: T | null;
}

export interface CoverageBusiness {
  id: string;
  operating: boolean;
  readiness: "verified" | "missing" | "unavailable";
}

export interface CoverageAdmission {
  id: string;
  kind: "initial" | "addition" | "replacement";
}

export interface CoverageEvidence {
  businesses: EvidenceRead<CoverageBusiness[]>;
  admissions: EvidenceRead<CoverageAdmission[]>;
  closureIds: EvidenceRead<string[]>;
  initialPlaces: EvidenceRead<number>;
  outstandingReplacementIds: EvidenceRead<string[]>;
  outstandingOrderBusinessIds: EvidenceRead<string[]>;
  lastVerifiedOperatingCount?: { count: number; observedAt: number } | null;
}

export interface CoverageProjection {
  availability: "complete" | "partial" | "unavailable";
  operatingCount: number | null;
  operatingCountLabel: "verified" | "last verified" | "unavailable";
  operatingCountObservedAt: number | null;
  initialPlaces: number | null;
  initialOpenings: number | null;
  additions: number | null;
  replacements: number | null;
  closures: number | null;
  unfilledInitialPlaces: number | null;
  outstandingReplacementNeeds: number | null;
  closedBusinessesWithOrders: number | null;
}

/**
 * Counts operating identities only when both operation and readiness are
 * verified. Agent presence and discovery results are deliberately irrelevant.
 */
export function projectCoverage(evidence: CoverageEvidence): CoverageProjection {
  const businessesRead = evidence.businesses;
  const businessRows = businessesRead.value;
  const byBusinessId = new Map<string, CoverageBusiness>();
  let duplicateConflict = false;
  for (const item of businessRows ?? []) {
    const prior = byBusinessId.get(item.id);
    if (prior && (prior.operating !== item.operating || prior.readiness !== item.readiness)) duplicateConflict = true;
    else if (!prior) byBusinessId.set(item.id, item);
  }
  const businesses = [...byBusinessId.values()];
  const businessComplete = businessesRead.availability === "complete" && businessRows !== null &&
    Number.isFinite(businessesRead.observedAt) && businessesRead.revision !== null && !duplicateConflict &&
    businesses.every(item => item.readiness === "verified");
  const count = businessComplete ? businesses.filter(item => item.operating).length : null;
  const last = evidence.lastVerifiedOperatingCount;
  const useLast = count === null && last != null && Number.isSafeInteger(last.count) && last.count >= 0 && Number.isFinite(last.observedAt);
  const admissionsComplete = isDatedComplete(evidence.admissions);
  const admissions = admissionsComplete ? evidence.admissions.value! : [];
  const distinctAdmissions = new Map(admissions.map(item => [item.id, item]));
  const initialOpenings = admissionsComplete ? [...distinctAdmissions.values()].filter(item => item.kind === "initial").length : null;
  const additions = admissionsComplete ? [...distinctAdmissions.values()].filter(item => item.kind === "addition").length : null;
  const replacements = admissionsComplete ? [...distinctAdmissions.values()].filter(item => item.kind === "replacement").length : null;
  const closureIds = isDatedComplete(evidence.closureIds) ? evidence.closureIds.value : null;
  const initialPlaces = isDatedComplete(evidence.initialPlaces) && Number.isSafeInteger(evidence.initialPlaces.value) && evidence.initialPlaces.value! >= 0
    ? evidence.initialPlaces.value : null;
  const replacementIds = isDatedComplete(evidence.outstandingReplacementIds) ? evidence.outstandingReplacementIds.value : null;
  const orderIds = isDatedComplete(evidence.outstandingOrderBusinessIds) ? evidence.outstandingOrderBusinessIds.value : null;
  const orderBusinesses = businesses && orderIds ? new Set(orderIds) : null;
  const closedWithOrders = businesses && orderBusinesses
    ? new Set(businesses.filter(item => !item.operating && orderBusinesses.has(item.id)).map(item => item.id)).size
    : null;
  const complete = businessComplete && admissionsComplete && initialPlaces !== null && replacementIds !== null && orderIds !== null && closureIds !== null;

  return {
    availability: complete ? "complete" : count !== null || useLast ? "partial" : "unavailable",
    operatingCount: count ?? (useLast ? last!.count : null),
    operatingCountLabel: count !== null ? "verified" : useLast ? "last verified" : "unavailable",
    operatingCountObservedAt: count !== null ? businessesRead.observedAt : useLast ? last!.observedAt : null,
    initialPlaces,
    initialOpenings,
    additions,
    replacements,
    closures: closureIds === null ? null : new Set(closureIds).size,
    unfilledInitialPlaces: initialPlaces === null || initialOpenings === null ? null : Math.max(0, initialPlaces - initialOpenings),
    outstandingReplacementNeeds: replacementIds === null ? null : new Set(replacementIds).size,
    closedBusinessesWithOrders: closedWithOrders,
  };
}

function isDatedComplete<T>(read: EvidenceRead<T>): read is EvidenceRead<T> & { value: T } {
  return read.availability === "complete" && read.value !== null && Number.isFinite(read.observedAt) && read.revision !== null;
}

export type PerformanceClass = "qualified" | "evaluating" | "improving" | "unresolved";

export function projectPerformanceCounts(read: EvidenceRead<Array<{ id: string; operating: boolean; classification: PerformanceClass }>>) {
  if (!isDatedComplete(read)) {
    return { availability: read.availability, counts: null, total: null, observedAt: read.observedAt } as const;
  }
  const allByIdentity = new Map<string, { id: string; operating: boolean; classification: PerformanceClass }>();
  let duplicateConflict = false;
  for (const item of read.value) {
    const prior = allByIdentity.get(item.id);
    if (prior && (prior.operating !== item.operating || (item.operating && prior.classification !== item.classification))) duplicateConflict = true;
    if (!prior) allByIdentity.set(item.id, item);
  }
  if (duplicateConflict) return { availability: "partial" as const, counts: null, total: null, observedAt: read.observedAt };
  const byIdentity = new Map<string, { id: string; operating: boolean; classification: PerformanceClass }>();
  for (const item of allByIdentity.values()) {
    if (!item.operating) continue;
    byIdentity.set(item.id, item);
  }
  const counts = { qualified: 0, evaluating: 0, improving: 0, unresolved: 0 };
  for (const item of byIdentity.values()) counts[item.classification]++;
  return { availability: "complete" as const, counts, total: byIdentity.size, observedAt: read.observedAt };
}

export interface TodayActivityEvent {
  id: string;
  recordedAt: number;
  kind: "accepted-order" | "initial-opening" | "addition" | "replacement";
}

/** `startAt` and `endAt` are the UTC instants for one Perth reporting day. */
export function projectTodayActivity(read: EvidenceRead<TodayActivityEvent[]>, startAt: number, endAt: number) {
  if (!isDatedComplete(read)) {
    return { availability: read.availability, acceptedOrders: null, openings: null, additions: null, replacements: null, observedAt: read.observedAt } as const;
  }
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) {
    return { availability: "unavailable" as const, acceptedOrders: null, openings: null, additions: null, replacements: null, observedAt: read.observedAt };
  }
  const events = new Map(read.value.filter(event => event.recordedAt >= startAt && event.recordedAt < endAt)
    .map(event => [event.id, event])).values();
  let acceptedOrders = 0, openings = 0, additions = 0, replacements = 0;
  for (const event of events) {
    if (event.kind === "accepted-order") acceptedOrders++;
    else {
      openings++;
      if (event.kind === "addition") additions++;
      if (event.kind === "replacement") replacements++;
    }
  }
  return { availability: "complete" as const, acceptedOrders, openings, additions, replacements, observedAt: read.observedAt };
}

export interface ConsequentialChange {
  id: string;
  causeId: string;
  scope: string;
  category: "correction" | "obligation" | "lifecycle" | "recovery" | "routine" | "money";
  impact: number;
  recordedAt: number;
  effectiveAt: number | null;
}

export interface ChangeCursor {
  scope: string;
  revision: string;
  recordedAt: number;
  id: string;
}

export function pageConsequentialChanges(
  read: EvidenceRead<ConsequentialChange[]>, scope: string, cursor: ChangeCursor | null = null, limit = 50,
) {
  if (read.availability !== "complete" || read.value === null) {
    return { availability: read.availability, items: [], total: null, nextCursor: null, staleCursor: false } as const;
  }
  if (read.revision === null || !Number.isFinite(read.observedAt)) {
    return { availability: "unavailable" as const, items: [], total: null, nextCursor: null, staleCursor: false };
  }
  if (cursor && (cursor.scope !== scope || cursor.revision !== read.revision)) {
    return { availability: "complete" as const, items: [], total: null, nextCursor: null, staleCursor: true } as const;
  }
  const scoped = uniqueConsequentialChanges(read.value.filter(item => item.scope === scope))
    .sort((a, b) => b.recordedAt - a.recordedAt || a.id.localeCompare(b.id));
  const start = cursor ? scoped.findIndex(item => item.recordedAt === cursor.recordedAt && item.id === cursor.id) + 1 : 0;
  if (cursor && start === 0) return { availability: "complete" as const, items: [], total: scoped.length, nextCursor: null, staleCursor: true };
  const boundedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const items = scoped.slice(start, start + boundedLimit);
  const last = items.at(-1);
  return {
    availability: "complete" as const,
    items,
    total: scoped.length,
    nextCursor: start + items.length < scoped.length && last
      ? { scope, revision: read.revision, recordedAt: last.recordedAt, id: last.id }
      : null,
    staleCursor: false,
  };
}

/** Dedupe source retries by cause and omit routine/money movements. */
export function rankConsequentialChanges(events: readonly ConsequentialChange[], limit = 3): ConsequentialChange[] {
  return uniqueConsequentialChanges(events)
    .sort((a, b) => b.impact - a.impact || b.recordedAt - a.recordedAt || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, Math.min(3, Math.floor(limit))));
}

function uniqueConsequentialChanges(events: readonly ConsequentialChange[]): ConsequentialChange[] {
  const unique = new Map<string, ConsequentialChange>();
  for (const event of events) {
    if (event.category === "routine" || event.category === "money") continue;
    const key = `${event.scope}\u0000${event.causeId}`;
    const previous = unique.get(key);
    if (!previous || event.recordedAt > previous.recordedAt ||
        (event.recordedAt === previous.recordedAt && event.id < previous.id)) unique.set(key, event);
  }
  return [...unique.values()];
}

export interface ChiefSummaryFacts {
  achieved?: string | null;
  constraint?: string | null;
  nextPermittedAction?: string | null;
  observedAt?: number | null;
  deliveryVerified?: boolean;
}

/** Builds a small local summary solely from supplied corroborated facts. */
export function summarizeChiefFacts(facts: ChiefSummaryFacts): string | null {
  const parts = [
    facts.achieved?.trim() ? `Achieved: ${facts.achieved.trim()}` : null,
    facts.constraint?.trim() ? `Constraint: ${facts.constraint.trim()}` : null,
    facts.nextPermittedAction?.trim() ? `Next: ${facts.nextPermittedAction.trim()}` : null,
    facts.deliveryVerified === false ? "Delivery evidence cannot be verified." : null,
    Number.isFinite(facts.observedAt) ? `Observed: ${new Date(facts.observedAt!).toISOString()}.` : null,
  ].filter((part): part is string => !!part);
  if (!parts.length) return null;
  const words = parts.join(" ").split(/\s+/);
  const summary = words.length > 60 ? `${words.slice(0, 60).join(" ").replace(/[.,;:]?$/, ".")}` : words.join(" ");
  return summary;
}
