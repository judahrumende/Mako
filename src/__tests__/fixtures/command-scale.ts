import { operationStore } from "../../commerce/commercial-store.js";

export const day = 86_400_000;
const offset = 8 * 3_600_000;
const date = (at: number) => new Date(at + offset).toISOString().slice(0, 10);
const id = (n: number) => "business-" + String(n).padStart(3, "0");

// Saved domain projections only. Never start a commercial cycle to populate a benchmark.
export function seedScalePortfolio(size: 1 | 100, now: number) {
  if (!process.env.ARCHIPELAGO_HOME || process.env.ARCHIPELAGO_ALLOW_PAID !== "0") throw Error("Disposable home required");
  const midnight = Math.floor((now + offset) / day) * day - offset;
  const openedAt = midnight - 14 * day;
  function record(n: number, index: number, netCents: number | null, revision = 1) {
    const businessId = id(n);
    const at = openedAt + index * day;
    const body = { businessId, openedAt, day: date(at), netCents, availability: [],
      coverage: netCents === null ? "unresolved" : "complete",
      gaps: netCents === null ? [{ id: "cost", reason: "private-vendor" }] : [],
      events: [{ id: "private-order-" + n }] };
    return [businessId, date(at), revision, revision === 1 ? at + day : midnight, JSON.stringify(body)];
  }
  const insert = "INSERT INTO business_performance VALUES(?,?,?,?,?)";
  operationStore(true, db => db.transaction(() => {
    db.exec(`CREATE TABLE portfolio_admissions(
        businessId TEXT PRIMARY KEY, managerId TEXT UNIQUE, trial INTEGER UNIQUE, copyId TEXT UNIQUE,
        template TEXT, version TEXT, scope TEXT UNIQUE, openedAt INTEGER, closedAt INTEGER,
        purpose TEXT, place INTEGER UNIQUE, predecessor TEXT UNIQUE, enabled INTEGER);
      CREATE TABLE IF NOT EXISTS business_performance(businessId TEXT, day TEXT, revision INTEGER,
        reviewedAt INTEGER, body TEXT, PRIMARY KEY(businessId,day,revision));`);
    const admit = db.prepare("INSERT INTO portfolio_admissions VALUES(?,?,?,?,'audit','v1',?,?,NULL,'initial',?,NULL,1)");
    const save = db.prepare(insert);
    for (let n = 1; n <= size; n++) {
      admit.run(id(n), "manager-" + n, n, "copy-" + n, "private-scope-" + n, openedAt, n);
      for (let i = 0; i < 14; i++) {
        const cents = n >= 98 && i === 11 ? null : n === 2 && i % 7 === 6 ? 9999 : 10000;
        save.run(...record(n, i, cents));
      }
    }
  })());
  return {
    reconcileCost() {
      if (size !== 100) throw new Error("No missing cost");
      operationStore(true, db => db.prepare(insert).run(...record(100, 11, 10000, 2)));
    },
  };
}
