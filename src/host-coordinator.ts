import path from "node:path";
import { authority, coordinator, digest, secret } from "./host-authority.js";
import { validateRequest } from "./host-protocol.js";

export function operateCoordinator(file: string, request: unknown, networkServer = true) {
  validateRequest(request);
  const db = coordinator(file, false, networkServer);
  try {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='relocation_pending'").get())
      throw new Error("Coordinator relocation is pending.");
    if (request.operation !== "check") db.exec(`CREATE TABLE IF NOT EXISTS network_leases(id TEXT PRIMARY KEY,host TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS restored_requirements(host TEXT PRIMARY KEY, services TEXT NOT NULL, metadata TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reconnect_checkpoints(host TEXT PRIMARY KEY,salesDigest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reconnect_health(host TEXT PRIMARY KEY,hashes TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS transfer_receipt(singleton INTEGER PRIMARY KEY,source TEXT NOT NULL,owner TEXT NOT NULL,epoch INTEGER NOT NULL);`);
    const transition = db.transaction(() => {
      const { operation: op, host, directory, args } = request;
      if (networkServer && op !== "check" && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='network_only'").get()) throw new Error("Coordinator has not been published.");
      if (!host || !/^[a-f0-9-]{36}$/.test(host.id) || !/^[a-f0-9]{64}$/.test(host.secret) ||
          typeof directory !== "string" || !path.isAbsolute(directory) || directory.length > 4096) throw new Error("Invalid host.");
      const current = authority(db);
      const row = db.prepare<[string], { secretHash: string; directory: string | null; armedEpoch: number | null; verifiedDigest: string | null }>(
        "SELECT * FROM hosts WHERE id=?").get(host.id);
      if (op === "pair") {
        const token = args.token;
        if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid invitation.");
        const invite = db.prepare<[string], { source: string; epoch: number; expires: number }>("SELECT * FROM invitations WHERE tokenHash=?").get(digest(token));
        if (!invite || invite.expires < Date.now() || invite.source !== current.owner || invite.epoch !== current.epoch || current.phase !== "active")
          throw new Error("Invitation expired or no longer current.");
        db.prepare("DELETE FROM invitations WHERE tokenHash=?").run(digest(token));
        db.prepare("INSERT INTO hosts(id,secretHash,directory) VALUES (?,?,?)").run(host.id, digest(host.secret), directory);
        db.prepare("UPDATE authority SET target=? WHERE singleton=1").run(host.id);
        return true;
      }
      if (!row || row.secretHash !== digest(host.secret) || row.directory !== directory) throw new Error("Unknown execution host.");
      const active = current.owner === host.id && current.phase === "active" && row.armedEpoch === current.epoch;
      const quiesced = current.owner === host.id && current.phase === "quiescing" && !!current.target;
      const unarmed = current.owner === host.id && current.phase === "active" && !!row.verifiedDigest && row.armedEpoch !== current.epoch;
      const need = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
      const hash = (value: unknown) => { if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid digest."); return value; };
      switch (op) {
        case "check": return { ...current, canDispatch: active };
        case "lease": {
          need(active, "Dispatch disabled.");
          const id = secret();
          db.prepare("INSERT INTO network_leases VALUES (?,?)").run(id, host.id);
          return id;
        }
        case "release":
          db.prepare("DELETE FROM network_leases WHERE id=? AND host=?").run(hash(args.id), host.id);
          return true;
        case "invite": {
          need(active, "Dispatch disabled.");
          const token = hash(args.token);
          db.prepare("DELETE FROM invitations").run();
          db.prepare("UPDATE authority SET target=NULL,bundleHash=NULL WHERE singleton=1").run();
          db.prepare("INSERT INTO invitations VALUES (?,?,?,?)").run(digest(token), host.id, current.epoch, Date.now() + 600000);
          return true;
        }
        case "quiesce":
          need(active && current.target, "Pair a target first.");
          need(!db.prepare("SELECT 1 FROM network_leases LIMIT 1").get(), "Wait for active execution to finish before handover.");
          db.prepare("UPDATE authority SET phase='quiescing',bundleHash=NULL WHERE singleton=1").run(); return true;
        case "bundle":
          need(quiesced && current.target === args.target, "The source must be quiesced with a paired target.");
          db.prepare("UPDATE authority SET bundleHash=? WHERE singleton=1").run(hash(args.hash));
          db.prepare("UPDATE hosts SET verifiedDigest=NULL WHERE id=?").run(current.target); return true;
        case "restoreCheck": {
          const expected = db.prepare<[], string>("SELECT bundleHash FROM authority").pluck().get();
          need(current.phase === "quiescing" && current.target === host.id && expected === hash(args.hash), "Transfer is not current for this paired target.");
          return true;
        }
        case "restored": {
          const expected = db.prepare<[], string>("SELECT bundleHash FROM authority").pluck().get();
          need(current.phase === "quiescing" && current.target === host.id && expected === hash(args.hash), "Transfer changed.");
          need(typeof args.destination === "string" && path.isAbsolute(args.destination), "Invalid destination.");
          db.prepare("INSERT OR REPLACE INTO restored_requirements VALUES (?,?,?)").run(host.id, JSON.stringify(args.services), JSON.stringify(args.metadata));
          db.prepare("UPDATE hosts SET verifiedDigest=?,directory=? WHERE id=?").run(expected, args.destination, host.id);
          return true;
        }
        case "transfer": {
          const receipt = db.prepare<[], { source: string; owner: string; epoch: number }>("SELECT source,owner,epoch FROM transfer_receipt WHERE singleton=1").get();
          if (receipt?.source === host.id && receipt.owner === current.owner && receipt.epoch === current.epoch && current.phase === "active")
            return { owner: receipt.owner, epoch: receipt.epoch };
          need(quiesced, "The source must be quiesced with a paired target.");
          const verified = db.prepare("SELECT 1 FROM hosts,authority WHERE hosts.id=authority.target AND verifiedDigest=authority.bundleHash AND bundleHash IS NOT NULL").get();
          need(verified, "Verify the target restore before transfer.");
          db.prepare("UPDATE authority SET owner=target,epoch=epoch+1,phase='active',target=NULL,bundleHash=NULL WHERE singleton=1").run();
          db.prepare("INSERT OR REPLACE INTO transfer_receipt VALUES (1,?,?,?)").run(host.id, current.target, current.epoch + 1);
          return { owner: current.target, epoch: current.epoch + 1 };
        }
        case "requirements": {
          need(unarmed, "This host does not own an unarmed verified restore.");
          const req = db.prepare<[string], { services: string; metadata: string }>("SELECT services,metadata FROM restored_requirements WHERE host=?").get(host.id);
          const sales = db.prepare<[string], string>("SELECT salesDigest FROM reconnect_checkpoints WHERE host=?").pluck().get(host.id);
          const health = db.prepare<[string], string>("SELECT hashes FROM reconnect_health WHERE host=?").pluck().get(host.id);
          return { ...req, sales, health: health ? JSON.parse(health) : {} };
        }
        case "checkpoint":
          need(unarmed, "This host does not own an unarmed verified restore.");
          if (args.sales) db.prepare("INSERT OR REPLACE INTO reconnect_checkpoints VALUES (?,?)").run(host.id, hash(args.sales));
          if (args.health) db.prepare("INSERT OR REPLACE INTO reconnect_health VALUES (?,?)").run(host.id, JSON.stringify(args.health));
          return true;
        case "arm":
          need(unarmed || active, "This host does not own execution.");
          if (unarmed) db.prepare("UPDATE hosts SET armedEpoch=? WHERE id=? AND verifiedDigest IS NOT NULL").run(current.epoch, host.id);
          return true;
        case "cancel":
          need(quiesced, "The source must be quiesced with a paired target.");
          db.prepare("UPDATE authority SET phase='active',target=NULL,bundleHash=NULL WHERE singleton=1").run();
          db.prepare("DELETE FROM invitations").run(); return true;
        default: throw new Error("Unknown coordinator operation.");
      }
    });
    return request.operation === "check" ? transition.deferred() : transition.immediate();
  } finally { db.close(); }
}
