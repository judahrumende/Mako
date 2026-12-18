// Run with Node 22 and the repository's tsx loader. All bindings are local.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { AgentMail } from "../../src/integrations/agent-mail.ts";

const root = dirname(fileURLToPath(import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "archipelago-mail-check-"));
const wrangler = join(root, "node_modules/.bin/wrangler");
const token = randomBytes(32).toString("hex");
const env = { PATH: process.env.PATH, HOME: temp, CI: "true", WRANGLER_SEND_METRICS: "false" };
let child, app;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function run(args) {
  const result = spawnSync(wrangler, args, { cwd: root, env, encoding: "utf8", timeout: 60000 });
  if (result.status !== 0) throw new Error("Local Wrangler command failed: " + (result.stderr || result.error || "").toString().slice(-1200));
}
try {
  const config = join(temp, "wrangler.json");
  writeFileSync(config, JSON.stringify({
    name: "archipelago-mail-local-check", main: join(root, "worker.mjs"),
    compatibility_date: "2026-12-01", compatibility_flags: ["nodejs_compat"],
    vars: { DOMAIN: "agents.example.com", FREE_PLAN_CONFIRMED: "yes", FREE_INBOX_LIMIT: "2", FREE_DAILY_LIMIT: "10" },
    d1_databases: [{ binding: "DB", database_name: "local-mail", database_id: "00000000-0000-4000-8000-000000000001" }],
  }));
  writeFileSync(join(temp, ".dev.vars"), "API_KEY=" + token + "\n", { mode: 0o600 });
  run(["d1", "execute", "DB", "--local", "--config", config, "--persist-to", join(temp, "state"), "--file", join(root, "schema.sql")]);
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  child = spawn(wrangler, ["dev", "--local", "--config", config, "--persist-to", join(temp, "state"), "--ip", "127.0.0.1", "--port", String(port)], { cwd: root, env, stdio: "ignore" });
  const origin = "http://127.0.0.1:" + port;
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error("Local Worker exited before readiness.");
    try { const r = await fetch(origin + "/v1/connection"); if (r.status === 401) { ready = true; break; } } catch {}
    await sleep(200);
  }
  if (!ready) throw new Error("Local Worker did not start.");
  async function deliver(to, subject, body) {
    const raw = "From: sender@example.com\r\nTo: " + to + "\r\nSubject: " + subject +
      "\r\nMessage-ID: <" + randomBytes(8).toString("hex") + "@example.com>\r\nContent-Type: text/plain\r\n\r\n" + body;
    const url = new URL(origin + "/cdn-cgi/local/email");
    url.searchParams.set("from", "sender@example.com"); url.searchParams.set("to", to);
    const response = await fetch(url, { method: "POST", body: raw });
    if (!response.ok) throw new Error("Local email handler failed: " + response.status);
  }
  const secrets = new Map();
  app = new AgentMail({
    database: join(temp, "agent-mail.db"), isActiveAgent: () => true,
    vault: { get: k => secrets.get(k), put: (k, v) => secrets.set(k, v), remove: k => secrets.delete(k) },
    fetcher: (url, init) => fetch(origin + new URL(String(url)).pathname + new URL(String(url)).search, init),
  });
  let refused = false;
  try { await app.connect("https://gateway.example.com", token); } catch { refused = true; }
  if (!refused) throw new Error("Unverified routing was accepted.");
  await deliver("probe@agents.example.com", "Probe", "Local routing probe");
  const status = await app.connect("https://gateway.example.com", token);
  if (!status.configured || status.domain !== "agents.example.com") throw new Error("App connection failed.");
  const inbox = await app.ensureInbox("chief");
  await deliver(inbox.email, "Local test", "Hello from the local Worker");
  const messages = await app.read("chief");
  if (!JSON.stringify(messages).includes("Hello from the local Worker")) throw new Error("App did not read the local D1 message.");
  console.log("PASS: local workerd, D1, MIME routing, gateway authentication and application connection/read.");
} finally {
  app?.close();
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([new Promise(resolve => child.once("exit", resolve)), sleep(3000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  rmSync(temp, { recursive: true, force: true });
}
