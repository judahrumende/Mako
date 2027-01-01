import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { operationStore } from "../commerce/commercial-store.js";

afterEach(() => vi.unstubAllEnvs());

it.each([false, true])("preserves legacy bindings when a v1 marker already exists: %s", (marked) => {
  const home = mkdtempSync(join(tmpdir(), "operation-store-migration-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const legacy = new Database(join(home, "commercial-operation.db"));
    try {
      if (marked) legacy.exec(`CREATE TABLE operation_schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
        INSERT INTO operation_schema_version VALUES (1, 123);`);
      legacy.exec(`CREATE TABLE business_work_effect_bindings (
        effectId TEXT PRIMARY KEY,provider TEXT NOT NULL,account TEXT NOT NULL,operationId TEXT NOT NULL,reservationId TEXT);
        INSERT INTO business_work_effect_bindings VALUES ('effect','provider','account','operation','reservation');`);
    } finally {
      legacy.close();
    }
    const original = { effectId: "effect", provider: "provider", account: "account", operationId: "operation", reservationId: "reservation" };
    operationStore(false, db => {
      expect(db.readonly).toBe(true);
      expect(db.prepare("SELECT * FROM business_work_effect_bindings").all()).toEqual([original]);
    });
    const migrated = operationStore(true, db => {
      expect(db.prepare("SELECT executorId,intentHash FROM business_work_effect_bindings").get())
        .toEqual({ executorId: null, intentHash: null });
      db.prepare("UPDATE business_work_effect_bindings SET executorId=?,intentHash=? WHERE effectId=?").run("worker", "intent", "effect");
      return db.prepare("SELECT version,applied_at FROM operation_schema_version ORDER BY version").all();
    });
    expect(migrated).toMatchObject([{ version: 1 }, { version: 2 }, { version: 3 }]);
    if (marked) expect(migrated[0]).toEqual({ version: 1, applied_at: 123 });
    operationStore(true, db => {
      expect(db.prepare("SELECT * FROM business_work_effect_bindings").all())
        .toEqual([{ ...original, executorId: "worker", intentHash: "intent" }]);
      expect(db.prepare("SELECT version,applied_at FROM operation_schema_version ORDER BY version").all()).toEqual(migrated);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("serializes simultaneous first writers and installs the binding table before publishing v3", async () => {
  const home = mkdtempSync(join(tmpdir(), "operation-store-race-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const writers = ["first", "second"].map(id => spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { operationStore } from "./src/commerce/commercial-store.ts";
    process.once("message", () => {
      operationStore(true, db => db.prepare("INSERT INTO business_work_effect_bindings (effectId,provider,account,operationId,executorId,intentHash) VALUES (?, 'provider', 'account', 'operation', 'worker', 'intent')").run(process.argv[1]));
      process.disconnect();
    });
    process.send("ready");
  `, id], { env: { ...process.env, ARCHIPELAGO_HOME: home }, stdio: ["ignore", "ignore", "inherit", "ipc"] }));
  try {
    const exits = writers.map(writer => once(writer, "exit"));
    await Promise.all(writers.map((writer, i) => Promise.race([once(writer, "message"), exits[i].then(() => { throw Error("Writer exited before ready"); })])));
    writers.forEach(writer => writer.send("start"));
    expect(await Promise.all(exits)).toEqual([[0, null], [0, null]]);
    operationStore(false, db => {
      expect(db.prepare("SELECT version FROM operation_schema_version ORDER BY version").pluck().all()).toEqual([1, 2, 3]);
      expect(db.prepare("SELECT effectId FROM business_work_effect_bindings ORDER BY effectId").pluck().all()).toEqual(["first", "second"]);
    });
  } finally {
    for (const writer of writers) if (writer.exitCode === null) writer.kill();
    rmSync(home, { recursive: true, force: true });
  }
});

it("upgrades v2 without inferring payment links and preserves them on replay", () => {
  const home = mkdtempSync(join(tmpdir(), "operation-store-v2-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    operationStore(true, db => db.exec(`
      DROP TABLE business_work_payment_links;
      DROP TABLE business_work_evidence_references;
      DELETE FROM operation_schema_version WHERE version=3;
      INSERT INTO business_work_effect_bindings VALUES ('old','stripe','acct','pi',NULL,'agent','intent');`));
    operationStore(false, db => {
      expect(db.prepare("SELECT version FROM operation_schema_version ORDER BY version").pluck().all()).toEqual([1, 2]);
    });
    operationStore(true, db => {
      expect(db.prepare("SELECT * FROM business_work_payment_links").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM business_work_evidence_references").all()).toEqual([]);
      db.prepare("INSERT INTO business_work_payment_links VALUES ('new','hash','stripe','acct','pi2')").run();
    });
    operationStore(true, db => {
      expect(db.prepare("SELECT effectId FROM business_work_payment_links").pluck().all()).toEqual(["new"]);
      expect(db.prepare("SELECT effectId FROM business_work_effect_bindings").pluck().all()).toEqual(["old"]);
      expect(db.prepare("SELECT version FROM operation_schema_version ORDER BY version").pluck().all()).toEqual([1, 2, 3]);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
