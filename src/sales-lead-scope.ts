import type Database from "better-sqlite3";
import { demandStore } from "./sales-demand.js";
import { commercialEnabled, operationStore } from "./commerce/commercial-mandate.js";

// A stopped trial can still have outstanding receipts and accepted quotes.
// Only new acquisition work depends on the current commercial mandate.
export function leadDemand(db: Database.Database, leadId: string, acquisition = false, readOnly = false) {
  const manual = demandStore(db, undefined, !readOnly);
  const row = db.prepare<[string], { experimentId: number }>(
    "SELECT experimentId FROM demand_parallel_leads WHERE leadId=?").get(leadId);
  if (!row) {
    if(acquisition && db.prepare(`SELECT 1 FROM demand_observations
        WHERE leadId=? AND kind='conversation' AND substr(trim(evidence),1,1)='['
        UNION ALL SELECT 1 FROM sales_inbound WHERE leadId=? AND substr(trim(subject),1,1)='['`).get(leadId,leadId))
      throw Error("Wait for the assigned business to admit this buyer.");
    return { demand: manual, parallel: false };
  }
  const demand = demandStore(db, row.experimentId, !readOnly);
  if (acquisition) {
    if (!commercialEnabled() || !operationStore(false, store => store.prepare("SELECT 1 FROM ventures WHERE key=? AND state!='retired'").get("demand:" + row.experimentId))) throw new Error("Commercial operation is paused or needs review.");
    if (!demand.requireActive().automatic) throw new Error("The lead assignment is invalid.");
    if (demand.organizationSuppressed(leadId)) throw new Error("This organization has opted out.");
  }
  return { demand, parallel: true };
}
