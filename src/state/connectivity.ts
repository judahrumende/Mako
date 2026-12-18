import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import { privateRead, privateWrite } from "../private-storage.js";
import { fleetCopyMarker } from "./fleet-state.js";
import { hostIdentity, hostMayDispatch, reconnectAllowed } from "../host-authority.js";

const file = () => path.join(fleetDirectory(), "connectivity.db");
const identity = "connectivity-host";
const fingerprint = (host: string) => createHash("sha256").update(host).digest("hex");

type Outage = { outage: string; host: string; state: "offline" | "awaiting" };

function current(db: Database.Database) {
  return db.prepare<[], Outage>("SELECT outage, host, state FROM outages WHERE continued IS NULL").get();
}

function lost(db: Database.Database, host: string) {
  db.prepare("DELETE FROM outages WHERE continued IS NULL").run();
  db.prepare("INSERT INTO outages(outage,host,lost,state) VALUES (?,?,?,'offline')")
    .run(randomUUID(), host, Date.now());
}

type ConnectivityStatus = { state: "online"; review?: unknown } | { state: "inactive" | "offline" } |
  { state: "awaiting"; outage: string };

export function connectivityStatus(): ConnectivityStatus {
  const paired = hostIdentity();
  if ((paired && !hostMayDispatch()) || (fleetCopyMarker() && !hostMayDispatch())) return { state: "inactive" };
  if (!fs.lstatSync(file(), { throwIfNoEntry: false })) return { state: "online" };
  const db = new Database(file(), { readonly: true, fileMustExist: true });
  try {
    const last = db.prepare<[], Outage & { review: string; continued: number | null }>(
      "SELECT outage, host, state, continued, review FROM outages ORDER BY rowid DESC LIMIT 1").get();
    if (!last) return { state: "online" };
    if (!onCurrentHost(last) && !(paired && last.continued !== null)) return { state: "inactive" };
    if (last.continued !== null) return { state: "online", review: JSON.parse(last.review) };
    return last.state === "offline" ? { state: "offline" } : { state: "awaiting", outage: last.outage };
  } finally { db.close(); }
}

export function connectivity() {
  const status = connectivityStatus();
  return status.state === "online" ? undefined : status;
}

export class OnlineWorkPaused extends Error {}

export function requireOnline() {
  if (reconnectAllowed()) return;
  if (connectivity()) throw new OnlineWorkPaused("Online work is paused. Check Home or Live.");
}

export const onlineFetch: typeof fetch = async (input, init) => {
  requireOnline();
  return fetch(input, init);
};

function onCurrentHost(outage: Outage) {
  const host = privateRead(identity);
  return Boolean(host && outage.host === fingerprint(host));
}

export function observePath(online: boolean) {
  const previous = connectivity();
  if (previous?.state === "inactive") return;
  if (online ? previous?.state !== "offline" : previous?.state === "offline") return;
  fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
  const db = new Database(file());
  try {
    db.transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS outages (
        outage TEXT PRIMARY KEY, host TEXT NOT NULL, lost INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('offline','awaiting')), continued INTEGER, review TEXT
      )`);
      const saved = current(db);
      if (saved && !onCurrentHost(saved)) return;
      if (online) {
        db.prepare("UPDATE outages SET state='awaiting' WHERE continued IS NULL").run();
      } else if (saved?.state !== "offline") {
        let host = privateRead(identity);
        if (!host) {
          host = randomUUID();
          privateWrite(identity, host);
        }
        lost(db, fingerprint(host));
      }
    }).immediate();
  } finally { db.close(); }
}

export function continueOnline<T extends object>(outage: string, review: () => T, online: () => boolean) {
  if (connectivity()?.state !== "awaiting") return false;
  const db = new Database(file(), { fileMustExist: true });
  try {
    return db.transaction(() => {
      const saved = current(db);
      if (!saved || saved.state !== "awaiting" || saved.outage !== outage || !onCurrentHost(saved)) return false;
      const result = review();
      if (!online()) {
        lost(db, saved.host);
        return false;
      }
      db.prepare("UPDATE outages SET continued=?, review=? WHERE outage=?")
        .run(Date.now(), JSON.stringify(result), outage);
      return result;
    }).immediate();
  } finally { db.close(); }
}
