import type Database from "better-sqlite3";

export function redactTeamRequests(db: Database.Database, fleetDomain?: "ledger" | "agent"): void;
