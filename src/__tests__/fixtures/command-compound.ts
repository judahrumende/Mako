import { randomUUID } from "node:crypto";
import { setUnattended } from "../../local-config.js";
import { reconcileVentures, venturePage } from "../../commerce/ventures.js";
import { operationStore } from "../../commerce/commercial-store.js";
import { updateWallet } from "../../dashboard/pay-wallet.js";

const start = Date.parse("2026-12-01T00:00:00+08:00");
export const now = start + 7 * 86_400_000;
export const mixed = "Check earnings, investigate two declines and allocate A$500 from my Owner wallet";

export function seedDeclines(directory: string) {
  setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 200_000_000, maxRequestNanos: 20_000_000 });
  reconcileVentures(["Harbour", "Beacon"].map(name => ({ name, key: name.toLowerCase(), startedAt: start,
    brief: "Private", evidence: "Private", exposure: 10, priority: 1, pending: false, completed: false, netCents: null })), start);
  const ids = venturePage().items.map(row => (row as { id: string }).id);
  operationStore(true, db => {
    db.exec(`CREATE TABLE portfolio_admissions(businessId TEXT PRIMARY KEY,openedAt INTEGER,closedAt INTEGER,
        purpose TEXT,enabled INTEGER,trial INTEGER);
      CREATE TABLE IF NOT EXISTS business_performance(businessId TEXT,day TEXT,revision INTEGER,reviewedAt INTEGER,body TEXT);`);
    for (const [index, businessId] of ids.entries()) {
      db.prepare("INSERT INTO portfolio_admissions VALUES(?,?,NULL,'initial',1,?)").run(businessId, start, index + 1);
      for (let i = 1; i <= 7; i++) {
        const day = "2026-12-0" + i;
        db.prepare("INSERT INTO business_performance VALUES(?,?,1,?,?)").run(businessId, day, start + i * 86_400_000,
          JSON.stringify({ businessId, day, openedAt: start, coverage: "complete", gaps: [], availability: [], netCents: 1000 }));
      }
    }
  });
  updateWallet({ kind: "issue", holder: "Fixture Owner" });
  updateWallet({ kind: "deposit", id: randomUUID(), amount: "800", settled: true, detail: "fixture",
    confirmed: true, version: null, seed: 20_000 });
  return ids;
}
