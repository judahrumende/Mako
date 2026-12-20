import type Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { operationStore } from "./commercial-store.js";
import { ownerClock, type OwnerReceipt } from "./owner-clock.js";

// A saved commercial launch makes the Owner minimum applicable. Older fleets
// without a launch retain their saved purchase-budget rules.
export function livePayoutRequirement(db:Database.Database, now:number) {
  if (!existsSync(join(fleetDirectory(),"commercial-operation.db"))) return null;
  const launch = operationStore(false,operation =>
    operation.prepare<[],{launch:number}>("SELECT launch FROM operation WHERE id=1").get()?.launch ?? null);
  if (launch === null) return null;
  const hasHistory = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='owner_earnings'").get();
  const receipts = hasHistory ? db.prepare<[],OwnerReceipt & {deposit:string; currentDeposit:string; reversal:number|null}>(`
    SELECT e.statementId id,e.cents,e.at,e.deposit,r.statementId currentDeposit,v.reversedAt reversal
    FROM owner_earnings e LEFT JOIN bank_receipts r USING(reference)
    LEFT JOIN bank_reversals v USING(reference)`).all().map(row=>{
      if (!row.currentDeposit || row.deposit!==row.currentDeposit) throw Error("Owner evidence requires review.");
      return {...row,reversedAt:row.reversal ?? undefined};
    }) : [];
  return ownerClock(launch,now,receipts);
}
