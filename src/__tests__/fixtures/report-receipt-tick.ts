import { join } from "node:path";
import Database from "better-sqlite3";
import { orderOperations } from "../../order-operations.js";

// Run one real tick per process. Keep only synthetic request fields in a
// separate store so a local rollback cannot undo the simulated acceptance.
const [mode, agent] = process.argv.slice(2);
const db = new Database(join(process.env.ARCHIPELAGO_HOME!, "fixture-effects.db"));
db.exec(`CREATE TABLE IF NOT EXISTS calls(key TEXT, body TEXT);
  CREATE TABLE IF NOT EXISTS effects(key TEXT PRIMARY KEY, body TEXT, receipt TEXT);`);
globalThis.fetch = async (url, init) => {
  const key = new Headers(init?.headers).get("Idempotency-Key");
  if (String(url) !== "https://fixture.invalid/report" || init?.method !== "POST" ||
      !key || typeof init.body !== "string") throw Error("Unexpected fixture request");
  db.prepare("INSERT INTO calls VALUES (?,?)").run(key, init.body);
  db.prepare("INSERT OR IGNORE INTO effects VALUES (?, ?, 'fixture-ack')").run(key, init.body);
  const receipt = db.prepare("SELECT receipt FROM effects WHERE key=? AND body=?").pluck().get(key, init.body);
  if (!receipt) throw Error("Changed payload");
  return Response.json({ receipt });
};
const result = await orderOperations(agent).tick();
db.close();
if (mode === "crash") process.kill(process.pid, "SIGKILL");
else process.stdout.write(JSON.stringify(result ?? null));
