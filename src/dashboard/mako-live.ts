import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { parsePilotEvent } from "../commercial-pilot-input.js";
import { readCustomerPaymentLedger } from "../commerce/customer-payment-ledger.js";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { localReadOrMutation, sendJson, type RouteHandler } from "./dashboard-http.js";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
type Place = [string, number, number];
export type LiveOrder = {
  key: string; scope: string; business: string; at: number; recorded: number;
  exact: boolean; cents: number; refunds: number; place: Place | null;
};
type Snapshot = { now: number; startedAt: number | null; orders: LiveOrder[];
  businesses: string[]; unavailable: string[]; excluded: number };
const current = () => process.env.ARCHIPELAGO_BUSINESS_NAME || "Main business";

// Earlier operator-confirmed live USD receipts remain visible. Read the
// dedicated ledger without opening a writer or creating a missing database.
function legacyReceipts() {
  const file = join(fleetDirectory(), "commercial-pilot.db");
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) throw Error("Invalid receipt ledger");
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 250 });
  try {
    const rows = db.prepare<[], { order_id: string; recorded_at: string; payload: string }>(
      "SELECT order_id,recorded_at,payload FROM pilot_entries WHERE kind IN ('payment','hold','resolve-hold','refund','reversal') ORDER BY rowid"
    ).all();
    const groups = new Map<string, typeof rows>();
    for (const row of rows) groups.set(row.order_id, [...(groups.get(row.order_id) ?? []), row]);
    return [...groups.values()].flatMap(group => {
      const entries = group.map(row => parsePilotEvent(JSON.parse(row.payload)));
      const index = entries.findIndex(e => e.kind === "payment");
      const payment = entries[index];
      if (payment?.kind !== "payment" || !payment.receipt) return [];
      const held = new Set<string>();
      let refunds = 0;
      for (const e of entries) {
        if (e.kind === "hold") held.add(e.ref);
        if (e.kind === "resolve-hold") held.delete(e.ref);
        if (e.kind === "refund" || e.kind === "reversal") refunds += e.cents;
      }
      const { receivedAt, receivedOn, invoiceRef } = payment.receipt;
      const at = Date.parse(receivedAt ?? receivedOn), recorded = Date.parse(group[index].recorded_at);
      if (!Number.isFinite(at) || !Number.isFinite(recorded) || refunds > payment.cents) throw Error("Invalid receipt");
      return [{ ref: payment.ref, invoiceRef, at, recorded, exact: !!receivedAt,
        cents: payment.cents, refunds, held: held.size > 0 }];
    });
  } finally { db.close(); }
}

function localSnapshot(now: number): Snapshot {
  const scope = current();
  const ledger = readCustomerPaymentLedger(now);
  const legacy = legacyReceipts();
  const orders: LiveOrder[] = [];
  let excluded = ledger.review.length;
  // A manual invoice that also appears in the reconciled ledger is never
  // counted a second time, including when the newer evidence is held.
  const linked = new Set(ledger.payments.flatMap(p => [
    p.reference, p.paymentId, p.bankStatementId ?? "", p.provider + ":" + p.paymentId
  ]).filter(Boolean));
  for (const p of ledger.payments) {
    if (p.currency !== "USD") continue;
    if (p.independentAt === null || p.independentAt > now || !["settled", "refunded", "reversed"].includes(p.state) ||
        !Number.isSafeInteger(p.paidAt) || p.paidAt > now) { excluded++; continue; }
    const location = p.cityLocation;
    orders.push({ key: digest(JSON.stringify([p.provider, p.sellerAbn, p.paymentId])),
      scope, business: p.business, at: p.paidAt, recorded: p.history[0]?.observedAt ?? p.observedAt,
      exact: p.timePrecision === "instant", cents: p.amountCents, refunds: p.amountCents - p.netCents,
      place: location ? [location.city, location.longitude, location.latitude] : null });
  }
  for (const p of legacy) {
    if (linked.has(p.ref) || linked.has(p.invoiceRef)) continue;
    if (p.held || p.at > now || p.recorded > now) { excluded++; continue; }
    orders.push({ key: digest("manual:" + p.ref), scope, business: scope, at: p.at,
      recorded: p.recorded, exact: p.exact, cents: p.cents, refunds: p.refunds, place: null });
  }
  return { now, startedAt: commercialLaunchClock(now).launch, orders,
    businesses: [scope], unavailable: [], excluded };
}

export const makoLiveRoutes: RouteHandler = async ({ request, response, pathname }) => {
  if (pathname !== "/api/mako-live") return false;
  if (!localReadOrMutation(request) || request.method !== "GET")
    return sendJson(response, 403, { error: "Local read only." });
  const now = Date.now(), scope = current();
  let local: Snapshot;
  try { local = localSnapshot(now); }
  catch { local = { now, startedAt: null, orders: [], businesses: [scope], unavailable: [scope], excluded: 0 }; }
  if (process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN) return sendJson(response, 200, local);
  // The directory supplies only loopback origins for independently scoped
  // dashboards. Each child reads its own ledger and never reads its peers.
  try {
    const directory = await fetch("http://" + request.headers.host + "/api/businesses?destinations=1", {
      redirect: "error", signal: AbortSignal.timeout(1800)
    });
    if (!directory.ok) throw Error("Directory unavailable");
    const { destinations } = await directory.json() as { destinations: { name: string; origin?: string }[] };
    if (!Array.isArray(destinations)) throw Error("Invalid directory");
    const children = await Promise.all(destinations.filter(d => d.name !== scope).map(async d => {
      try {
        if (!d.origin || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(d.origin)) throw Error("Invalid origin");
        const result = await fetch(d.origin + "/api/mako-live", { redirect: "error", signal: AbortSignal.timeout(1800) });
        if (!result.ok) throw Error("Unavailable");
        const data = await result.json() as Snapshot;
        if (!Array.isArray(data.orders) || !Array.isArray(data.businesses) || !Array.isArray(data.unavailable)) throw Error("Invalid snapshot");
        return { name: d.name, data };
      } catch { return { name: d.name, data: null }; }
    }));
    for (const child of children) {
      if (!child.data) { local.unavailable.push(child.name); local.businesses.push(child.name); continue; }
      local.orders.push(...child.data.orders);
      local.businesses.push(...child.data.businesses);
      local.unavailable.push(...child.data.unavailable);
      local.excluded += child.data.excluded;
    }
    // A shared provider identity cannot be credited to two Businesses.
    const counts = new Map<string, number>();
    for (const o of local.orders) counts.set(o.key, (counts.get(o.key) ?? 0) + 1);
    local.excluded += local.orders.filter(o => counts.get(o.key)! > 1).length;
    local.orders = local.orders.filter(o => counts.get(o.key) === 1);
    local.businesses = [...new Set(local.businesses)];
    local.orders.sort((a,b) => a.recorded - b.recorded || a.key.localeCompare(b.key));
  } catch {
    local.unavailable.push("*");
  }
  return sendJson(response, 200, local);
};
