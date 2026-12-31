import type Database from "better-sqlite3";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore} from "./commercial-store.js";
import {hasSqliteTable as has} from "./sqlite-table.js";
import {DAY, evaluateBusinessDays, firstFullDay, perthDate, perthStart,
  type AvailabilityEvidence, type BusinessEvidence, type PerformanceDay} from "./business-performance-days.js";
import {businessPerformanceEvidence, performanceScopes} from "./business-performance-evidence.js";

export * from "./business-performance-days.js";
type DB = Database.Database;
type Stored = {businessId:string; day:string; revision:number; reviewedAt:number; body:string};
const present = () => existsSync(join(fleetDirectory(),"commercial-operation.db"));

// Internal monitor ingestion only. Keep superseded observations for audit.
export function recordBusinessAvailability(businessId:string, observation:AvailabilityEvidence, version:number) {
  if (!businessId || !observation.id.trim() || !Number.isSafeInteger(version) || version < 1 ||
      !Number.isSafeInteger(observation.start) || !Number.isSafeInteger(observation.end) ||
      observation.start < 0 || observation.start >= observation.end || typeof observation.independent !== "boolean" ||
      !["technical","available","uncertain"].includes(observation.kind)) throw Error("Invalid availability record.");
  operationStore(true,db=>db.transaction(()=>{
    const body = JSON.stringify(observation);
    const prior = db.prepare<[string,string,number],{body:string}>(`SELECT body FROM business_performance_availability
      WHERE businessId=? AND id=? AND version=?`).get(businessId,observation.id,version);
    if (prior && prior.body !== body) throw Error("Conflicting availability revision.");
    if (!prior) db.prepare("INSERT INTO business_performance_availability VALUES(?,?,?,?)")
      .run(businessId,observation.id,version,body);
  }).immediate());
}

const latest = `SELECT p.* FROM business_performance p WHERE p.revision=(
  SELECT max(r.revision) FROM business_performance r WHERE r.businessId=p.businessId AND r.day=p.day)`;
function save(db:DB, inputs:BusinessEvidence[], now:number) {
  const history = db.prepare<[string],Stored>(latest+" AND p.businessId=? ORDER BY day");
  const insert = db.prepare("INSERT INTO business_performance VALUES(?,?,?,?,?)");
  const close = db.prepare("INSERT OR IGNORE INTO business_performance_closures VALUES(?,?,?)");
  const availability = db.prepare<[string],{body:string}>(`SELECT a.body FROM business_performance_availability a
    WHERE a.businessId=? AND a.version=(SELECT max(b.version) FROM business_performance_availability b
      WHERE a.businessId=b.businessId AND a.id=b.id) ORDER BY a.id`);
  for (const input of inputs) {
    const previous = history.all(input.businessId);
    if (previous.some(r=>r.reviewedAt > now)) continue;
    const saved = new Map(previous.map(r=>[r.day,r]));
    const openedAt = previous.length ? (JSON.parse(previous[0].body) as PerformanceDay).openedAt : input.openedAt;
    const records = availability.all(input.businessId).map(row=>JSON.parse(row.body) as AvailabilityEvidence);
    for (const row of evaluateBusinessDays({...input,openedAt,availability:[...input.availability,...records]},now)) {
      const prior = saved.get(row.day);
      const body = JSON.stringify(row);
      if (prior?.body === body) continue;
      insert.run(input.businessId,row.day,(prior?.revision ?? 0)+1,now,body);
      if (row.state === "closed") close.run(input.businessId,row.day,now);
    }
  }
}

export function runBusinessPerformanceReview(now=Date.now()) {
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid review time.");
  return operationStore(true,db=>db.transaction(()=>{
    if (db.prepare("SELECT 1 FROM business_performance_clock WHERE reviewedAt>?").get(now))
      return summary(db,now);
    db.prepare("INSERT OR REPLACE INTO business_performance_clock VALUES(1,?)").run(now);
    const scopes = performanceScopes(db);
    save(db,businessPerformanceEvidence(scopes,now),now);
    return summary(db,now);
  }).immediate());
}

export function readBusinessPerformanceHistory(businessId:string) {
  if (!present()) return [];
  return operationStore(false,db=>!has(db,"business_performance") ? [] :
    db.prepare<[string],Stored>("SELECT * FROM business_performance WHERE businessId=? ORDER BY day,revision")
      .all(businessId).map(r=>({...JSON.parse(r.body) as PerformanceDay,revision:r.revision,reviewedAt:r.reviewedAt})));
}

function summary(db:DB|undefined, now:number) {
  const latestCompletedDay = perthDate(perthStart(now)-DAY);
  const rows = db && has(db,"business_performance") ? db.prepare<[],Stored>(latest+`
    AND p.day=(SELECT max(d.day) FROM business_performance d WHERE d.businessId=p.businessId)
    ORDER BY businessId`).all() : [];
  const closures = new Set(db && has(db,"business_performance_closures") ?
    db.prepare<[],{businessId:string}>("SELECT businessId FROM business_performance_closures").all().map(r=>r.businessId) : []);
  const counts = {observing:0,retained:0,improving:0,unresolved:0,closed:0};
  const items = rows.map(r=>{
    const {events,availability,gaps,...item} = JSON.parse(r.body) as PerformanceDay;
    // A corrected assessment cannot silently re-open an already replaced business.
    if (closures.has(item.businessId) && item.state !== "closed") {
      item.state = "unresolved";
      item.acceptsNewOrders = false;
      item.reason = "Reassess corrected closure before allowing new orders.";
    }
    counts[item.state]++;
    return {...item,revision:r.revision,reviewedAt:r.reviewedAt};
  });
  const current = new Map(items.map(i=>[i.businessId,i.day]));
  const overdue = db ? performanceScopes(db).filter(s=>firstFullDay(s.openedAt)<perthStart(now) &&
    !closures.has(s.businessId) && current.get(s.businessId)!==latestCompletedDay).length : 0;
  const hasReviews = !!db && has(db,"business_performance");
  const hasClock = !!db && has(db,"business_performance_clock");
  return {available:hasReviews && hasClock, latestCompletedDay, items, counts, overdue,
    reason:hasReviews && hasClock ? null : "Business performance records have not been confirmed."};
}

export function readBusinessPerformance(now=Date.now()) {
  return present() ? operationStore(false,db=>db.transaction(()=>summary(db,now))()) : summary(undefined,now);
}
