import { createHash } from "node:crypto";
import { operationStore } from "./commercial-store.js";
import type { ServiceCostComponent, ServiceLabor } from "./service-mandate.js";

export type OrderCostEvidence =
  | { status: "unavailable"; reason: "currency" | "milestone" | "invalid" | "inaccessible" }
  | { status: "order-records"; currency: "AUD"; deliveryCents: number | null; acquisitionCents: number | null;
      ownerLaborCents: number | null; ownerFeeCents: number | null; evidenceDigest: string };

type Delivery = { id: number; cents: number; at: number; evidence: string };
const amount = (n: number) => Number.isSafeInteger(n) && n >= 0;

// These are order-level analysis inputs. Never add an Owner fee to the processor fee,
// allocate an order across milestones, or infer Job spending from the order.
export function readOrderCostEvidence(reference: string, currency: string, milestone: boolean, now: number): OrderCostEvidence {
  if (currency !== "AUD") return { status: "unavailable", reason: "currency" };
  if (milestone) return { status: "unavailable", reason: "milestone" };
  try {
    return operationStore(false, db => db.transaction((): OrderCostEvidence => {
      const exists = (name: string) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
      const delivery = exists("service_costs") ? db.prepare<[string], Delivery>(
        "SELECT id,cents,at,evidence FROM service_costs WHERE reference=? ORDER BY id DESC LIMIT 1").get(reference) : undefined;
      const components = exists("service_cost_components") ? db.prepare<[string], ServiceCostComponent>(
        "SELECT * FROM service_cost_components WHERE reference=? ORDER BY sourceId").all(reference) : [];
      const labor = exists("service_owner_labor") ? db.prepare<[string], ServiceLabor>(
        "SELECT * FROM service_owner_labor WHERE reference=? ORDER BY sourceId").all(reference) : [];
      const valid = (row: { at: number; evidence: string }) => Number.isSafeInteger(row.at) && row.at > 0 && row.at <= now &&
        typeof row.evidence === "string" && row.evidence.trim().length > 0;
      const invalid = { status: "unavailable", reason: "invalid" } as const;
      if (delivery && (!valid(delivery) || !amount(delivery.cents))) return invalid;
      const sources = new Set<string>();
      for (const row of [...components, ...labor]) {
        if (!valid(row) || !row.sourceId || sources.has(row.sourceId)) return invalid;
        sources.add(row.sourceId);
      }
      const sums = { acquisition: null, fee: null } as Record<"acquisition" | "fee", number | null>;
      for (const row of components) {
        if ((row.category !== "fee" && row.category !== "acquisition") || !amount(row.cents)) return invalid;
        const sum = (sums[row.category] ?? 0) + row.cents;
        if (!amount(sum)) return invalid;
        sums[row.category] = sum;
      }
      let ownerLaborCents: number | null = null;
      for (const row of labor) {
        if (!amount(row.minutes) || row.minutes > 1440 || !amount(row.hourlyCents) || row.hourlyCents > 100_000_000 ||
            (row.minutes === 0) !== (row.hourlyCents === 0) || row.costCents !== Math.ceil(row.minutes * row.hourlyCents / 60))
          return invalid;
        ownerLaborCents = (ownerLaborCents ?? 0) + row.costCents;
        if (!amount(ownerLaborCents)) return invalid;
      }
      const evidenceDigest = createHash("sha256").update(JSON.stringify(["order-costs-v1", reference, currency,
        delivery, components, labor])).digest("hex");
      return { status: "order-records", currency: "AUD", deliveryCents: delivery?.cents ?? null,
        acquisitionCents: sums.acquisition, ownerFeeCents: sums.fee, ownerLaborCents, evidenceDigest };
    })());
  } catch {
    return { status: "unavailable", reason: "inaccessible" };
  }
}
