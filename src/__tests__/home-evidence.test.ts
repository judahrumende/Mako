import { expect, it } from "vitest";
import {
  projectCoverage,
  projectPerformanceCounts,
  projectTodayActivity,
  pageConsequentialChanges,
  rankConsequentialChanges,
  summarizeChiefFacts,
  type EvidenceRead,
} from "../dashboard/home-evidence.js";

const complete = <T>(value: T, observedAt = 1, revision = `revision-${observedAt}`): EvidenceRead<T> => ({ availability: "complete", value, observedAt, revision });

it("keeps operating coverage separate from historical openings, growth, replacements and obligations", () => {
  const businesses = [
    ...Array.from({ length: 75 }, (_, i) => ({ id: `initial-${i}`, operating: true, readiness: "verified" as const })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: `replacement-${i}`, operating: true, readiness: "verified" as const })),
    ...Array.from({ length: 5 }, (_, i) => ({ id: `addition-${i}`, operating: true, readiness: "verified" as const })),
    ...Array.from({ length: 15 }, (_, i) => ({ id: `closed-${i}`, operating: false, readiness: "verified" as const })),
  ];
  const admissions = [
    ...Array.from({ length: 90 }, (_, i) => ({ id: `initial-${i}`, kind: "initial" as const })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: `replacement-${i}`, kind: "replacement" as const })),
    ...Array.from({ length: 5 }, (_, i) => ({ id: `addition-${i}`, kind: "addition" as const })),
  ];
  const result = projectCoverage({
    businesses: complete(businesses, 10), admissions: complete(admissions), closureIds: complete(Array.from({ length: 15 }, (_, i) => `closed-${i}`)),
    initialPlaces: complete(100), outstandingReplacementIds: complete(["need-a", "need-b", "need-a"]),
    outstandingOrderBusinessIds: complete(["closed-3", "initial-0"]),
  });
  expect(result).toMatchObject({ availability: "complete", operatingCount: 84, initialOpenings: 90,
    additions: 5, replacements: 4, closures: 15, unfilledInitialPlaces: 10,
    outstandingReplacementNeeds: 2, closedBusinessesWithOrders: 1 });
});

it("does not cap a fully evidenced portfolio at the original 100 places", () => {
  for (const count of [1, 100, 105]) {
    const businesses = Array.from({ length: count }, (_, i) => ({ id: `b-${i}`, operating: true, readiness: "verified" as const }));
    const result = projectCoverage({ businesses: complete(businesses), admissions: complete([]), closureIds: complete([]),
      initialPlaces: complete(100), outstandingReplacementIds: complete([]), outstandingOrderBusinessIds: complete([]) });
    expect(result.operatingCount).toBe(count);
  }
});

it("does not turn missing or incomplete readiness into an operating zero", () => {
  const unavailable = projectCoverage({
    businesses: { availability: "unavailable", value: null, observedAt: null, revision: null },
    admissions: { availability: "unavailable", value: null, observedAt: null, revision: null },
    closureIds: { availability: "unavailable", value: null, observedAt: null, revision: null },
    initialPlaces: { availability: "unavailable", value: null, observedAt: null, revision: null },
    outstandingReplacementIds: { availability: "unavailable", value: null, observedAt: null, revision: null },
    outstandingOrderBusinessIds: { availability: "unavailable", value: null, observedAt: null, revision: null },
  });
  expect(unavailable).toMatchObject({ availability: "unavailable", operatingCount: null, operatingCountLabel: "unavailable" });

  const lastVerified = projectCoverage({
    businesses: { availability: "partial", value: [{ id: "x", operating: true, readiness: "unavailable" }], observedAt: 20, revision: null },
    admissions: { availability: "partial", value: null, observedAt: 20, revision: null }, closureIds: { availability: "partial", value: null, observedAt: 20, revision: null },
    initialPlaces: { availability: "partial", value: null, observedAt: 20, revision: null },
    outstandingReplacementIds: { availability: "partial", value: null, observedAt: 20, revision: null },
    outstandingOrderBusinessIds: { availability: "partial", value: null, observedAt: 20, revision: null },
    lastVerifiedOperatingCount: { count: 7, observedAt: 12 },
  });
  expect(lastVerified).toMatchObject({ availability: "partial", operatingCount: 7, operatingCountLabel: "last verified", operatingCountObservedAt: 12 });

  const missing = projectCoverage({
    businesses: complete([{ id: "unknown", operating: false, readiness: "missing" }], 21),
    admissions: complete([]), closureIds: complete([]), initialPlaces: complete(100),
    outstandingReplacementIds: complete([]), outstandingOrderBusinessIds: complete([]),
  });
  expect(missing).toMatchObject({ availability: "unavailable", operatingCount: null, operatingCountLabel: "unavailable" });

  const conflictingDuplicate = projectCoverage({
    businesses: complete([{ id: "same", operating: true, readiness: "verified" }, { id: "same", operating: false, readiness: "verified" }]),
    admissions: complete([]), closureIds: complete([]), initialPlaces: complete(100),
    outstandingReplacementIds: complete([]), outstandingOrderBusinessIds: complete([]),
  });
  expect(conflictingDuplicate.operatingCount).toBeNull();
  expect(projectCoverage({
    businesses: complete([]), admissions: complete([]), closureIds: complete([]), initialPlaces: complete(-1),
    outstandingReplacementIds: complete([]), outstandingOrderBusinessIds: complete([]),
  }).initialPlaces).toBeNull();
});

it("keeps performance counts unknown when the read is incomplete", () => {
  expect(projectPerformanceCounts({ availability: "partial", value: [], observedAt: 42, revision: null }))
    .toMatchObject({ availability: "partial", counts: null, total: null, observedAt: 42 });
  expect(projectPerformanceCounts(complete([{ id: "a", operating: true, classification: "qualified" as const },
    { id: "a", operating: true, classification: "qualified" as const },
    { id: "b", operating: true, classification: "improving" as const },
    { id: "closed", operating: false, classification: "unresolved" as const }])))
    .toMatchObject({ availability: "complete", counts: { qualified: 1, evaluating: 0, improving: 1, unresolved: 0 }, total: 2 });
  expect(projectPerformanceCounts(complete([{ id: "same", operating: true, classification: "qualified" },
    { id: "same", operating: true, classification: "unresolved" }]))).toMatchObject({ availability: "partial", counts: null, total: null });
  expect(projectPerformanceCounts(complete([{ id: "same", operating: true, classification: "qualified" },
    { id: "same", operating: false, classification: "qualified" }]))).toMatchObject({ availability: "partial", counts: null, total: null });
  const fourClasses = [
    ...Array.from({ length: 52 }, (_, i) => ({ id: `q-${i}`, operating: true, classification: "qualified" as const })),
    ...Array.from({ length: 18 }, (_, i) => ({ id: `e-${i}`, operating: true, classification: "evaluating" as const })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: `i-${i}`, operating: true, classification: "improving" as const })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: `u-${i}`, operating: true, classification: "unresolved" as const })),
  ];
  expect(projectPerformanceCounts(complete(fourClasses)).counts).toEqual({ qualified: 52, evaluating: 18, improving: 8, unresolved: 6 });
});

it("counts distinct accepted orders and openings only from a complete day feed", () => {
  expect(projectTodayActivity(complete([
    { id: "order-1", recordedAt: 2, kind: "accepted-order" },
    { id: "order-1", recordedAt: 3, kind: "accepted-order" },
    { id: "open-1", recordedAt: 4, kind: "initial-opening" },
    { id: "replace-1", recordedAt: 5, kind: "replacement" },
    { id: "add-1", recordedAt: 6, kind: "addition" },
    { id: "before-midnight", recordedAt: 1, kind: "accepted-order" },
    { id: "after-day", recordedAt: 20, kind: "accepted-order" },
  ]), 2, 20)).toMatchObject({ availability: "complete", acceptedOrders: 1, openings: 3, additions: 1, replacements: 1 });
  expect(projectTodayActivity({ availability: "partial", value: [], observedAt: 5, revision: null }, 2, 20))
    .toMatchObject({ availability: "partial", acceptedOrders: null, openings: null });
});

it("ranks consequential changes by cause once and leaves money movements to their own projection", () => {
  const ranked = rankConsequentialChanges([
    { id: "retry-old", causeId: "order-1", scope: "b1", category: "obligation", impact: 2, recordedAt: 10, effectiveAt: 2 },
    { id: "retry-new", causeId: "order-1", scope: "b1", category: "obligation", impact: 2, recordedAt: 20, effectiveAt: 2 },
    { id: "recovery", causeId: "recovered", scope: "b1", category: "recovery", impact: 5, recordedAt: 12, effectiveAt: 12 },
    { id: "receipt", causeId: "receipt", scope: "b1", category: "money", impact: 999, recordedAt: 30, effectiveAt: 30 },
    { id: "routine", causeId: "heartbeat", scope: "b1", category: "routine", impact: 100, recordedAt: 31, effectiveAt: 31 },
  ]);
  expect(ranked.map(item => item.id)).toEqual(["recovery", "retry-new"]);
});

it("pages the full change history by recording time and rejects stale or cross-scope cursors", () => {
  const events = Array.from({ length: 55 }, (_, i) => ({ id: `e-${String(i).padStart(2, "0")}`, causeId: `c-${i}`,
    scope: "business-a", category: "lifecycle" as const, impact: 1, recordedAt: 100 - i, effectiveAt: 20 }));
  events.push({ id: "other", causeId: "other", scope: "business-b", category: "lifecycle", impact: 1, recordedAt: 100, effectiveAt: 20 });
  const read = complete(events, 500);
  const first = pageConsequentialChanges(read, "business-a");
  expect(first.items).toHaveLength(50);
  expect(first.total).toBe(55);
  const second = pageConsequentialChanges(read, "business-a", first.nextCursor);
  expect(second.items).toHaveLength(5);
  expect(second.total).toBe(55);
  expect(pageConsequentialChanges(read, "business-b", first.nextCursor).staleCursor).toBe(true);
  expect(pageConsequentialChanges(complete(events, 500, "different-position"), "business-a", first.nextCursor).staleCursor).toBe(true);
});

it("builds a bounded local Chief summary from supplied facts only", () => {
  expect(summarizeChiefFacts({ achieved: "Completed the review.", constraint: "One record is missing.",
    nextPermittedAction: "Recheck that record.", deliveryVerified: false, observedAt: 0 }))
    .toBe("Achieved: Completed the review. Constraint: One record is missing. Next: Recheck that record. Delivery evidence cannot be verified. Observed: 1970-01-01T00:00:00.000Z.");
  expect(summarizeChiefFacts({})).toBeNull();
  expect(summarizeChiefFacts({ achieved: Array(80).fill("evidence").join(" ") })!.split(/\s+/)).toHaveLength(60);
});
