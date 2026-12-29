import { createHash } from "node:crypto";
import { hasSqliteTable } from "./sqlite-table.js";
import { operationStore, withOperationReadSnapshot } from "./commercial-store.js";

export type VentureInventoryScope = { kind: "portfolio" } | { kind: "business"; businessId: string };
export type RecordedVentureInventory = {
  availability: "partial" | "unavailable";
  scope: VentureInventoryScope;
  observedAt: number;
  revision: string | null;
  source: "ventures";
  coverage: "recorded-rows-only" | "unavailable";
  coverageReason: string;
  recordedCounts: { total: number; active: number; profitable: number; retired: number } | null;
};

const unavailable = (scope: VentureInventoryScope, observedAt: number, reason: string): RecordedVentureInventory => ({
  availability: "unavailable", scope, observedAt, revision: null, source: "ventures", coverage: "unavailable",
  coverageReason: reason, recordedCounts: null,
});

/** Reads durable venture state without initializing the commercial store or writing schema. */
export function readRecordedVentureInventory(scope: VentureInventoryScope, observedAt = Date.now()): RecordedVentureInventory {
  if (!Number.isSafeInteger(observedAt) || observedAt < 0 || observedAt > 8.64e15) throw Error("Invalid observation time.");
  if (scope.kind !== "portfolio" && (scope.kind !== "business" || !/^[a-zA-Z0-9_-]{1,100}$/.test(scope.businessId)))
    throw Error("Choose one explicit portfolio or Business scope.");
  try {
    return withOperationReadSnapshot(() => operationStore(false, db => {
      if (!hasSqliteTable(db, "ventures")) return unavailable(scope, observedAt, "No durable venture ledger is present.");
      const columns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(ventures)").all().map(row => row.name));
      if (!["id", "state", "startedAt", "retiredAt"].every(column => columns.has(column)))
        return unavailable(scope, observedAt, "The venture ledger lacks lifecycle timestamps or stable identities.");
      const rows = scope.kind === "portfolio"
        ? db.prepare<[], { id: string; state: string; startedAt: number; retiredAt: number | null }>(
          "SELECT id,state,startedAt,retiredAt FROM ventures ORDER BY id").all()
        : db.prepare<[string], { id: string; state: string; startedAt: number; retiredAt: number | null }>(
          "SELECT id,state,startedAt,retiredAt FROM ventures WHERE id=? ORDER BY id").all(scope.businessId);
      if (scope.kind === "business" && !rows.length)
        return unavailable(scope, observedAt, "No venture record matches this Business scope; absence does not establish zero.");
      const ids = new Set<string>();
      let duplicateIdentity = false;
      let invalidIdentity = false;
      for (const row of rows) {
        if (typeof row.id !== "string" || !row.id.trim()) { invalidIdentity = true; continue; }
        if (ids.has(row.id)) duplicateIdentity = true;
        ids.add(row.id);
      }
      const valid = !duplicateIdentity && !invalidIdentity && rows.every(row => {
        const validStart = Number.isSafeInteger(row.startedAt) && row.startedAt >= 0 && row.startedAt <= observedAt;
        const validRetirement = row.retiredAt === null || Number.isSafeInteger(row.retiredAt) &&
          row.retiredAt >= row.startedAt && row.retiredAt <= observedAt;
        const stateMatchesTime = row.state === "retired" ? row.retiredAt !== null :
          (row.state === "active" || row.state === "profitable") && row.retiredAt === null;
        return typeof row.id === "string" && !!row.id.trim() && validStart && validRetirement && stateMatchesTime;
      });
      const counts = rows.reduce((result, row) => {
        result.total++;
        if (row.state === "active") result.active++;
        else if (row.state === "profitable") result.profitable++;
        else if (row.state === "retired") result.retired++;
        return result;
      }, { total: 0, active: 0, profitable: 0, retired: 0 });
      const revision = createHash("sha256").update(JSON.stringify([scope, rows])).digest("hex");
      return {
        availability: "partial" as const,
        scope,
        observedAt,
        revision,
        source: "ventures" as const,
        coverage: "recorded-rows-only" as const,
        coverageReason: valid
          ? "Counts describe persisted venture rows only. The source has no durable completeness marker for all portfolio admissions."
          : duplicateIdentity ? "Duplicate persisted venture identities prevent trustworthy recorded counts."
            : invalidIdentity ? "Some persisted venture rows lack a stable nonempty identity."
              : "Some persisted venture rows have future or contradictory lifecycle evidence; recorded counts remain unknown.",
        recordedCounts: valid ? counts : null,
      };
    }));
  } catch {
    return unavailable(scope, observedAt, "The venture ledger could not be read consistently.");
  }
}
