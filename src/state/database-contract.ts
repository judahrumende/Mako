import type { agentRecords } from "./agent-records.js";
import type { turnRecords } from "./turn-records.js";
import type { installedResources } from "./installed-resources.js";
import type { financialRecords } from "./financial-records.js";
import type { heartbeatRecords } from "./heartbeat-records.js";
import type { inboxRecords } from "./inbox-records.js";
import type { fleetHistory } from "./fleet-history.js";

export interface AutomatonDatabase extends
  ReturnType<typeof agentRecords>,
  ReturnType<typeof turnRecords>,
  ReturnType<typeof installedResources>,
  ReturnType<typeof financialRecords>,
  ReturnType<typeof heartbeatRecords>,
  ReturnType<typeof inboxRecords>,
  ReturnType<typeof fleetHistory> {
  runTransaction<T>(fn: () => T): T;
  close(): void;
  raw: import("better-sqlite3").Database;
}
