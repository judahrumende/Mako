import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { hasSqliteTable as has } from "../commerce/sqlite-table.js";
import { readSales } from "../sales-store.js";
import { finderAssignmentsBatch } from "../commerce/customer-finder.js";
import { operationStore, withOperationReadSnapshot } from "../commerce/commercial-store.js";

export const portfolioEnabled = () => process.env.ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO === "1";
// Perth has observed UTC+8 throughout the lifetime of the commercial ledger.
const day = 86_400_000;
const perthOffset = 8 * 3_600_000;
const perthStart = (at: number) => Math.floor((at + perthOffset) / day) * day - perthOffset;
const perthDate = (at: number) => new Date(at + perthOffset).toISOString().slice(0, 10);
const revisionOf = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
type Scope = { kind: "portfolio" } | { kind: "business"; businessId: string };
type Business = { trial: number | null; businessId: string; openedAt: number; closedAt: number | null; purpose: string | null; enabled: number | null };
type Review = { day: string; revision: number; reviewedAt: number; body: string };

type Availability = { id: string; independent: boolean; kind: string; start: number; end: number };

function assess(business: Business, reviews: Review[], now: number) {
  const { businessId, openedAt } = business;
  const latest = new Map(reviews.map(r => [r.day, r]));
  const window: string[] = [];
  const amounts: number[] = [];
  let failedAt: number | null = null;
  let dueAt = 0;
  let due = false;
  let weeklyNetCents: number | null = null;
  const period = () => failedAt === null ? null : { failedOn: perthDate(failedAt), dueOn: perthDate(dueAt) };
  const unresolved = (reason: string) => ({ businessId, status: "unresolved", weeklyNetCents: null,
    recovery: period(), reason });
  // Replay once from the actual opening so later low readings never restart a decline.
  for (let at = perthStart(openedAt + day - 1); at < perthStart(now); at += day) {
    const row = latest.get(perthDate(at));
    if (!row) return unresolved("Reconcile daily costs through " + perthDate(at) + " Perth.");
    let evidence;
    try { evidence = JSON.parse(row.body); }
    catch { return unresolved("Verify the saved review."); }
    if (!Number.isSafeInteger(row.reviewedAt) || row.reviewedAt < at + day || evidence?.businessId !== businessId ||
        evidence.day !== row.day || evidence.openedAt !== openedAt || !Number.isSafeInteger(evidence.netCents) ||
        evidence.state === "unresolved" || !Array.isArray(evidence.gaps) || evidence.gaps.length || !Array.isArray(evidence.availability)) {
      return unresolved("Reconcile daily costs.");
    }
    const availability: Availability[] = evidence.availability;
    const outage = availability.some(a => a.independent === true && a.kind === "technical" && a.id &&
      Number.isSafeInteger(a.start) && Number.isSafeInteger(a.end) && a.start <= at && a.end >= at + day);
    if (evidence.coverage !== (outage ? "outage" : "complete") ||
        availability.some(a => a.kind === "uncertain" || (outage && a.kind === "available" && a.independent))) {
      return unresolved("Verify availability.");
    }
    if (outage) {
      if (failedAt !== null && !due) dueAt += day;
      continue;
    }
    window.push(row.day);
    amounts.push(evidence.netCents);
    if (window.length > 7) { window.shift(); amounts.shift(); }
    if (window.length < 7) continue;
    weeklyNetCents = Number(amounts.reduce((a, b) => a + BigInt(b), 0n));
    if (!Number.isSafeInteger(weeklyNetCents)) {
      return unresolved("Verify financial totals.");
    }
    if (due) continue;
    if (failedAt !== null && at >= dueAt) {
      if (weeklyNetCents >= 70_000) failedAt = null;
      else due = true; // Only the commercial owner can record closure.
    } else if (failedAt === null && weeklyNetCents < 70_000) {
      failedAt = at;
      dueAt = at + 7 * day;
    }
  }
  const recovery = period();
  const status = weeklyNetCents === null ? "observing" : due ? "review_due" : recovery ? "improving" : "qualified";
  return { businessId, status, weeklyNetCents, recovery, window,
    reason: weeklyNetCents === null ? "Awaiting seven complete Perth trading days." : undefined };
}

function assessment(business: Business, now: number, reviews: Review[]) {
  const { businessId } = business;
  const source = { source: "portfolio", revision: revisionOf([business, reviews]),
    reviewedAt: reviews.reduce<number | null>((t, r) => Math.max(t ?? 0, r.reviewedAt), null) };
  try {
    return { ...source, ...assess(business, reviews, now) };
  } catch {
    return { ...source, businessId, status: "unresolved", weeklyNetCents: null, reason: "Verify the saved review." };
  }
}

// Count new automatic opportunity trials on the day they began. An admission
// filling a closure has its own lineage and cannot satisfy daily discovery.
function dailyActivity(businesses: Business[], admissions: boolean, now: number) {
  const first = perthStart(now) - 6 * day;
  const replacements = new Set(businesses.filter(b => b.purpose === "replacement").map(b => b.trial));
  let trials: { id: number; startedAt: number }[] | undefined;
  try {
    trials = readSales(db => db.prepare<[number, number], { id: number; startedAt: number }>(`
      SELECT id,startedAt FROM demand_experiments WHERE startedAt BETWEEN ? AND ?
      AND automatic=1 AND opportunityKey IS NOT NULL`).all(first, now));
  } catch { /* Older Sales stores cannot establish a zero. */ }
  return Array.from({ length: 7 }, (_, i) => {
    const date = perthDate(first + i * day);
    const opened = businesses.filter(b => perthDate(b.openedAt) === date);
    return { date,
      opportunities: trials?.filter(t => !replacements.has(t.id) && perthDate(t.startedAt) === date).length ?? null,
      replacements: admissions ? opened.filter(b => b.purpose === "replacement").length : null,
      additions: admissions ? opened.filter(b => b.purpose === "addition").length : null };
  });
}

function operatingEvidence(db: Database.Database, businesses: Business[], now: number) {
  const ids = businesses.filter(b => b.closedAt === null && b.enabled !== 0).map(b => b.businessId);
  const finders = finderAssignmentsBatch(ids);
  const today = perthDate(now);
  const ready = has(db, "portfolio_days") ? db.prepare<[string, number], {ready: number}>(
    "SELECT ready FROM portfolio_days WHERE day=? AND checkedAt<=?").get(today, now)?.ready : undefined;
  const reviewed = has(db, "portfolio_reviews") ? db.prepare<[string, number, string], {businessId: string}>(`
    SELECT businessId FROM portfolio_reviews WHERE day=? AND reviewedAt<=?
    AND businessId IN (SELECT value FROM json_each(?))`).all(today, now, JSON.stringify(ids)) : undefined;
  const checked = new Set(reviewed?.map(r => r.businessId));
  return (b: Business) => {
    if (b.closedAt !== null || b.enabled === 0) return false;
    const status = finders.get(b.businessId)?.status;
    if (status === "paused" || status === "unfunded") return false;
    if (b.purpose && (ready === 0 || (reviewed && !checked.has(b.businessId)))) return false;
    if (status !== "active" || (b.purpose && (ready !== 1 || !reviewed))) return null;
    return true;
  };
}

function snapshot(db: Database.Database, scope: Scope, now: number) {
  const id = scope.kind === "portfolio" ? null : scope.businessId;
  const admissions = has(db, "portfolio_admissions");
  if (!admissions && !has(db, "ventures")) return;
  // An active experiment may predate funding. Never infer a launch from
  // a trial, a positive contribution, a predecessor, or a private template.
  const businesses = admissions ? db.prepare<[string | null, number], Business>(`
    SELECT businessId,openedAt,closedAt,purpose,enabled,trial FROM portfolio_admissions
    WHERE businessId=coalesce(?,businessId) AND openedAt<=? ORDER BY businessId`).all(id, now)
    : db.prepare<[string | null, number], Business>(`
    SELECT id businessId,startedAt openedAt,retiredAt closedAt,NULL purpose,NULL enabled,NULL trial
    FROM ventures WHERE id=coalesce(?,id) AND startedAt<=? ORDER BY id`).all(id, now);
  if (id !== null && !businesses.length) return;
  if (has(db, "business_performance_closures")) {
    const closures = db.prepare<[string | null, number], { businessId: string; recordedAt: number }>(`
      SELECT businessId,recordedAt FROM business_performance_closures
      WHERE businessId=coalesce(?,businessId) AND recordedAt<=?`).all(id, now);
    const recorded = new Map(closures.map(c => [c.businessId, c.recordedAt]));
    for (const b of businesses) b.closedAt ??= recorded.get(b.businessId) ?? null;
  }
  const operating = operatingEvidence(db, businesses, now);
  const history = has(db, "business_performance") ? db.prepare<[string, number, string], Review>(`
    SELECT day,revision,reviewedAt,body FROM business_performance
    WHERE businessId=? AND reviewedAt<=? AND day<? ORDER BY day,revision`) : undefined;
  const rows = businesses.map(b => {
    const review = assessment(b, now, history?.all(b.businessId, now, perthDate(now)) ?? []);
    const result = b.closedAt === null ? review : { ...review, status: "closed", weeklyNetCents: null,
      reason: "Closed to new orders. Keep history and fulfil outstanding obligations." };
    const active = operating(b);
    return { ...result, key: b.businessId, calculated: result.weeklyNetCents, openedAt: b.purpose ? b.openedAt : null, closedAt: b.closedAt, purpose: b.purpose,
      operating: active, operatingReason: active === null ? "Current Finder or operating review unavailable." : undefined,
      label: result.weeklyNetCents === null ? "unknown" : "calculated" };
  });
  const daily = id === null ? dailyActivity(businesses, admissions, now) : undefined;
  return { rows, daily, launched: admissions ? rows.length : null };
}

function observe(scope: Scope, now: number) {
  try {
    return withOperationReadSnapshot(() => operationStore(false, db => snapshot(db, scope, now)));
  } catch {
    return undefined;
  }
}

function supportedScope(scope: Scope) {
  return (scope?.kind === "portfolio" && Object.keys(scope).length === 1) ||
    (scope?.kind === "business" && Object.keys(scope).length === 2 &&
      typeof scope.businessId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(scope.businessId));
}

type Page = { offset: number; revision: string };
const pageSize = 25;

export function readPortfolio(scope: Scope, observedAt: number, page?: Page) {
  if (!portfolioEnabled()) throw Error("Portfolio answers are disabled.");
  if (!Number.isSafeInteger(observedAt) || observedAt < 0 || observedAt > 8.64e15 - 10 * day) {
    throw Error("Invalid portfolio observation time.");
  }
  if (!supportedScope(scope)) throw Error("Choose an available Business or the portfolio.");
  const data = observe(scope, observedAt);
  const rows = data?.rows ?? [];
  const revision = revisionOf([scope, perthDate(observedAt), data]);
  const offset = page?.offset ?? 0;
  if (page && (page.revision !== revision || !Number.isSafeInteger(offset) ||
      offset <= 0 || offset % pageSize || offset >= rows.length)) {
    throw Error("Refresh the portfolio before viewing more Businesses.");
  }
  const eligible = rows.filter(r => r.status !== "closed");
  const assessed = eligible.filter(r => r.weeklyNetCents !== null).length;
  const missing = eligible.length - assessed;
  const qualified = data && (!missing || assessed) ? rows.filter(r => r.status === "qualified").length : null;
  const sum = Number(rows.reduce((n, r) => r.weeklyNetCents === null ? n : n + BigInt(r.weeklyNetCents), 0n));
  const assessedNetCents = assessed && Number.isSafeInteger(sum) ? sum : null;
  const operating = !data || eligible.some(r => r.operating === null) ? null : eligible.filter(r => r.operating).length;
  const declining = data && (!missing || assessed) ?
    eligible.filter(r => r.status === "improving" || r.status === "review_due").length : null;
  const summary = { ...(scope.kind === "portfolio" ? { templateCapacity: 100, daily: data?.daily ?? null } : {}),
    operating, declining, closed: data ? rows.length - eligible.length : null,
    launched: data?.launched ?? null, qualified, assessedNetCents, weeklyNetCents: missing ? null : assessedNetCents,
    netReason: !data ? "Business records unavailable." : missing ? "Incomplete assessment coverage." :
      !assessed ? "No eligible assessments." : assessedNetCents === null ? "Verify financial totals." : undefined };
  const end = offset + pageSize;
  const today = data?.daily?.at(-1);
  const activity = today ? ` ${today.date} Perth · new opportunity trials ${today.opportunities ?? "unknown"}, replacements ${today.replacements ?? "unknown"}.` : "";
  const discovery = today && today.opportunities !== null;
  const capacity = scope.kind === "portfolio" ? ` 100 template places. Launches ${summary.launched ?? "unknown"}.` : "";
  return {
    version: 1 as const, kind: "answer", operationType: "portfolio", state: "completed" as const,
    observedAt, currency: "AUD", jobId: null, approvalId: null, next: [] as string[],
    output: !data ? "Business records are unavailable. Check the selected scope and try again." :
      `${assessed} of ${eligible.length} assessed. ` + (qualified === null ? "Qualification is unresolved." :
        `${qualified} meet the A$700 seven-day threshold. ${declining} in decline.`) +
      ` Operating count ${operating ?? "unavailable"}. ${summary.closed} closed.` + capacity + activity +
      (missing ? " Check incomplete days and costs before growth." : " Growth requires independent review."),
    coverage: { assessed, missing, total: eligible.length }, rows: rows.slice(offset, end), summary,
    nextPage: end < rows.length ? { offset: end, revision } : null,
    sources: [{ id: "portfolio", kind: "portfolio", observedAt: data ? observedAt : null, revision: data ? revision : null,
      availability: !data ? "unavailable" : missing || operating === null ? "partial" : "current" },
      ...(today ? [{ id: "discovery", kind: "demand_experiments", observedAt: discovery ? observedAt : null,
        revision: discovery ? revisionOf(data?.daily) : null, availability: discovery ? "current" : "unavailable" }] : [])],
  };
}

export function portfolioCommand(request: {
  text: string; scope: Scope; modelSelection?: unknown; attachments?: unknown; workMode?: string;
}, observedAt: number) {
  if (!portfolioEnabled() || !supportedScope(request.scope) || request.modelSelection != null ||
      (request.workMode !== undefined && request.workMode !== "text") ||
      (request.attachments !== undefined && (!Array.isArray(request.attachments) || request.attachments.length)) ||
      !/^(?:which businesses (?:qualify|are (?:operating|declining|eligible for growth|operating, declining or eligible for growth))|how are my businesses doing)\??$/i
        .test(request.text.trim().replace(/\s+/g, " "))) return;
  return readPortfolio(request.scope, observedAt);
}
