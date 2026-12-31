import { sign, verify, type KeyObject } from "node:crypto";
import Database from "better-sqlite3";

// Executable contract only. The clock, boot registrations and SQLite store belong
// to the disposable coordinator. No host timestamp or cached lease grants access.
export const timing = { probe: 60_000, misses: 3, renew: 30_000, lease: 90_000 };
export type Identity = { hostId: string; bootId: string };
export type Request = Identity & {
  action: "probe" | "acquire" | "renew" | "admit" | "commit";
  at: number;
  epoch: number;
  operationId?: string;
  digest?: string;
};
export type Envelope = { body: string; signature: string };

export function signed(request: Request, key: KeyObject): Envelope {
  const body = JSON.stringify(request);
  return { body, signature: sign(null, Buffer.from(body), key).toString("base64") };
}

export function initialize(file: string, registrations: (Identity & { pem: string })[]) {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE authority (id INTEGER PRIMARY KEY CHECK(id=1), now INTEGER, healthy INTEGER,
      highWater INTEGER, healthySince INTEGER, epoch INTEGER, hostId TEXT, bootId TEXT, renewed INTEGER, expires INTEGER) STRICT;
    INSERT INTO authority VALUES (1,0,1,0,0,0,NULL,NULL,NULL,NULL);
    CREATE TABLE boots (hostId TEXT, bootId TEXT, pem TEXT UNIQUE, retired INTEGER DEFAULT 0,
      PRIMARY KEY(hostId,bootId)) STRICT;
    CREATE TABLE probes (hostId TEXT, bootId TEXT, at INTEGER, body TEXT, signature TEXT,
      PRIMARY KEY(hostId,bootId,at)) STRICT;
    CREATE TABLE intents (operationId TEXT PRIMARY KEY, digest TEXT, epoch INTEGER,
      hostId TEXT, bootId TEXT, outcome TEXT) STRICT;
  `);
  const register = db.prepare("INSERT INTO boots(hostId,bootId,pem) VALUES (@hostId,@bootId,@pem)");
  for (const entry of registrations) register.run(entry);
  return db;
}

type Authority = Identity & { now: number; healthy: number; highWater: number; healthySince: number | null;
  epoch: number; renewed: number; expires: number };

// Competing handlers share one serialization point. On reopen a missing or
// invalid database must throw, never bootstrap a new epoch from an empty file.
export function handler(file: string) {
  const db = new Database(file, { fileMustExist: true });
  db.pragma("synchronous = FULL");
  const last = db.prepare("SELECT max(at) FROM probes WHERE hostId=? AND bootId=?").pluck();
  const decide = db.transaction(({ body, signature }: Envelope) => {
    const a = db.prepare("SELECT * FROM authority WHERE id=1").get() as Authority;
    const { now } = a;
    if (a.healthy !== 1 || !Number.isSafeInteger(now) || now < a.highWater ||
        !Number.isSafeInteger(now + timing.lease)) {
      db.prepare("UPDATE authority SET healthySince=NULL").run();
      return "held";
    }
    db.prepare("UPDATE authority SET highWater=?,healthySince=coalesce(healthySince,?)").run(now, now);

    const request = JSON.parse(body) as Request;
    const { hostId, bootId, epoch, action, operationId, digest } = request;
    const key = db.prepare("SELECT pem FROM boots WHERE hostId=? AND bootId=? AND retired=0")
      .pluck().get(hostId, bootId) as string | undefined;
    if (!key || !verify(null, Buffer.from(body), key, Buffer.from(signature, "base64")) ||
        request.at !== now || epoch !== a.epoch) return "held";

    const probe = last.get(hostId, bootId) as number | null;
    if (action === "probe") {
      if (probe !== null && now - probe < timing.probe) return "held";
      db.prepare("INSERT INTO probes VALUES (?,?,?,?,?)").run(hostId, bootId, now, body, signature);
      return "recorded";
    }
    if (probe === null || now - probe >= timing.probe) return "held";
    if (action === "acquire") {
      if (a.epoch > 0) {
        const prior = last.get(a.hostId, a.bootId) as number | null;
        if (prior === null || now < a.expires || now - Math.max(prior, a.healthySince ?? now) < timing.misses * timing.probe) return "held";
        db.prepare("UPDATE boots SET retired=1 WHERE hostId=? AND bootId=?").run(a.hostId, a.bootId);
      }
      if (!Number.isSafeInteger(epoch + 1)) throw Error("Epoch exhausted");
      db.prepare("UPDATE authority SET hostId=?,bootId=?,epoch=?,renewed=?,expires=?")
        .run(hostId, bootId, epoch + 1, now, now + timing.lease);
      return epoch + 1;
    }
    if (hostId !== a.hostId || bootId !== a.bootId || now >= a.expires) return "held";
    if (action === "renew") {
      if (now - a.renewed !== timing.renew) return "held";
      db.prepare("UPDATE authority SET renewed=?,expires=?").run(now, now + timing.lease);
      return epoch;
    }
    if (now - a.renewed >= timing.renew || typeof operationId !== "string" ||
        !/^[a-zA-Z0-9:_-]{1,128}$/.test(operationId) || typeof digest !== "string" ||
        !/^[a-f0-9]{64}$/.test(digest)) return "held";
    if (action === "admit") {
      const result = db.prepare("INSERT INTO intents VALUES (?,?,?,?,?,'uncertain') ON CONFLICT(operationId) DO NOTHING")
        .run(operationId, digest, epoch, hostId, bootId);
      return result.changes === 1 ? { epoch, hostId, bootId, operationId, digest } : "reconcile";
    }
    if (action === "commit") {
      const result = db.prepare(`UPDATE intents SET outcome='confirmed' WHERE operationId=? AND digest=?
        AND epoch=? AND hostId=? AND bootId=? AND outcome='uncertain'`).run(operationId, digest, epoch, hostId, bootId);
      if (result.changes === 1) return "confirmed";
    }
    return "held";
  });
  return (message: Envelope) => decide.immediate(message);
}
