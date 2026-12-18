import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, lstatSync, openSync, closeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { createHash } from "node:crypto";
import { validDomain, checkRouting, checkResources, SetupError } from "./setup-policy.mjs";
import { agentVault } from "../../src/integrations/agent-vault.ts";
import { AgentMail } from "../../src/integrations/agent-mail.ts";

const root = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const domain = args[args.indexOf("--domain") + 1]?.toLowerCase();
const apply = args.includes("--apply");
const confirmed = args.includes("--confirm-free-plan");
const allowed = new Set(["--domain", domain, "--apply", "--confirm-free-plan"]);
if (!args.length || !validDomain(domain) || !args.includes("--domain") || args.some(a => !allowed.has(a))) {
  console.error("Usage: node --import tsx infrastructure/agent-mail/setup.mjs --domain dedicated-zone.example [--apply --confirm-free-plan]");
  process.exit(1);
}
if (apply && !confirmed) {
  console.error("Apply requires --confirm-free-plan after checking Cloudflare plans and quotas.");
  process.exit(1);
}
const local = join(root, ".local", domain);
const statePath = join(local, "state.json");
let lock;
function privateFile(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) {
    throw new SetupError("Setup state must be a private file owned by the current user.");
  }
}
function readState() {
  if (!existsSync(statePath)) return undefined;
  privateFile(statePath);
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  if (state.domain !== domain || !/^archipelago-mail-[a-f0-9]{12}$/.test(state.worker)) throw new SetupError("Invalid saved setup state.");
  return state;
}
function save(state) {
  const temp = statePath + ".tmp";
  writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600, flag: "wx" });
  renameSync(temp, statePath);
}
async function ask(question, secret = false) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new SetupError("Interactive terminal required, or supply CLOUDFLARE_API_TOKEN securely.");
  const sink = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const rl = createInterface({ input: process.stdin, output: secret ? sink : process.stderr, terminal: true });
  try {
    if (secret) process.stderr.write(question);
    const answer = await rl.question(secret ? "" : question);
    if (secret) process.stderr.write("\n");
    return answer.trim();
  } finally { rl.close(); }
}
let token;
async function api(path, method = "GET", body) {
  const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
    method, redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || !data.success) throw new SetupError("Cloudflare " + method + " " + path.split("?")[0] + " failed (" + response.status + "). Check token permissions and account state.");
  return data;
}
async function list(path) {
  const results = [];
  for (let page = 1; page <= 100; page++) {
    const data = await api(path + (path.includes("?") ? "&" : "?") + "per_page=100&page=" + page);
    if (!Array.isArray(data.result)) throw new SetupError("Unexpected Cloudflare list response.");
    results.push(...data.result);
    if (data.result_info?.total_pages ? page >= data.result_info.total_pages : data.result.length < 100) return results;
  }
  throw new SetupError("Cloudflare list exceeds the safe review limit.");
}
function wrangler(args, account, input) {
  const result = spawnSync(join(root, "node_modules/.bin/wrangler"), args, {
    cwd: local, encoding: "utf8", timeout: 180000, input,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
      CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account,
      WRANGLER_SEND_METRICS: "false", CI: "true" },
  });
  if (result.status !== 0) throw new SetupError("Wrangler " + args.slice(0, 2).join(" ") + " failed. Review provider state before retrying.");
}
async function main() {
  token = process.env.CLOUDFLARE_API_TOKEN || await ask("Cloudflare API token: ", true);
  if (!token || /[\s\x00-\x1f]/.test(token)) throw new SetupError("Invalid Cloudflare API token.");
  const zones = await list("/zones?name=" + encodeURIComponent(domain));
  const matches = zones.filter(z => z.name === domain && z.status === "active");
  if (matches.length !== 1) throw new SetupError("An active, dedicated Cloudflare zone matching the exact domain is required.");
  const zone = matches[0].id, account = matches[0].account?.id;
  if (!zone || !account) throw new SetupError("Could not identify the Cloudflare account.");
  let state = readState();
  const zonePath = "/zones/" + zone;
  const accountPath = "/accounts/" + account;
  const [dns, settings, rules, catchAll, databases, workers, subdomain] = await Promise.all([
    list(zonePath + "/dns_records?name=" + encodeURIComponent(domain)),
    api(zonePath + "/email/routing").then(x => x.result),
    list(zonePath + "/email/routing/rules"),
    api(zonePath + "/email/routing/rules/catch_all").then(x => x.result),
    list(accountPath + "/d1/database"),
    list(accountPath + "/workers/scripts"),
    api(accountPath + "/workers/subdomain").then(x => x.result),
  ]);
  if (!subdomain?.subdomain || !/^[a-z0-9-]+$/.test(subdomain.subdomain)) throw new SetupError("Enable a workers.dev account subdomain before setup.");
  checkRouting({ dns, settings, rules, catchAll, state });
  const db = state && databases.find(d => d.name === state.worker);
  const worker = state && workers.find(w => (w.id ?? w.name) === state.worker);
  checkResources(state, account, zone, db, worker);
  console.log("Read-only preflight passed for dedicated zone " + domain + ".");
  console.log("Plan: create or reuse one D1 database and Worker, apply schema, enable Email Routing and catch-all, then verify the app after an owner-sent probe.");
  console.log("Outbound is disabled. No email will be sent and no plan will be upgraded by this tool.");
  if (!apply) { console.log("No changes made. Use --apply --confirm-free-plan after reviewing quotas and the plan."); return; }
  if (await ask("Type the dedicated zone to authorize these changes: ") !== domain) throw new SetupError("Setup cancelled.");
  mkdirSync(local, { recursive: true, mode: 0o700 });
  const dirInfo = lstatSync(local);
  if (!dirInfo.isDirectory() || dirInfo.uid !== process.getuid?.() || (dirInfo.mode & 0o077)) throw new SetupError("Setup directory must be private.");
  const lockPath = join(local, "setup.lock");
  lock = { fd: openSync(lockPath, "wx", 0o600), path: lockPath };
  // Re-read under the lock to avoid two concurrent setup runs using stale state.
  const current = readState();
  if (JSON.stringify(current) !== JSON.stringify(state)) throw new SetupError("Setup state changed. Run preflight again.");
  if (!state) {
    state = { domain, zone, account, worker: "archipelago-mail-" + randomBytes(6).toString("hex") };
    if (databases.some(d => d.name === state.worker) || workers.some(w => (w.id ?? w.name) === state.worker)) throw new SetupError("Resource name collision.");
    save(state);
  }
  const keyName = "setup:" + domain;
  let secret = agentVault.get(keyName);
  if (!secret) {
    if (state.workerRequested) throw new SetupError("The saved gateway key is missing. Review Keychain before continuing.");
    secret = randomBytes(32).toString("hex");
    agentVault.put(keyName, secret);
  }
  if (!db) {
    state.dbRequested = true; save(state);
    const created = (await api(accountPath + "/d1/database", "POST", { name: state.worker })).result;
    if (!created?.uuid) throw new SetupError("D1 creation could not be confirmed.");
    state.dbId = created.uuid; save(state);
  } else { state.dbId = db.uuid; save(state); }
  const config = join(local, "wrangler.json");
  writeFileSync(config, JSON.stringify({
    name: state.worker, main: join(root, "worker.mjs"), compatibility_date: "2026-12-01",
    compatibility_flags: ["nodejs_compat"], workers_dev: true,
    vars: { DOMAIN: domain, FREE_PLAN_CONFIRMED: "yes", FREE_INBOX_LIMIT: "100", FREE_DAILY_LIMIT: "100" },
    d1_databases: [{ binding: "DB", database_name: state.worker, database_id: state.dbId }],
  }, null, 2), { mode: 0o600 });
  const digest = createHash("sha256");
  for (const name of ["worker.mjs", "gateway.mjs", "schema.sql", "package-lock.json"]) digest.update(readFileSync(join(root, name)));
  digest.update(domain);
  const version = digest.digest("hex");
  const schemaVersion = createHash("sha256").update(readFileSync(join(root, "schema.sql"))).digest("hex");
  if (state.schemaVersion !== schemaVersion) {
    wrangler(["d1", "execute", "DB", "--remote", "--config", config, "--file", join(root, "schema.sql")], account);
    state.schemaVersion = schemaVersion; save(state);
  }
  if (!state.deployed || state.version !== version) {
    state.workerRequested = true; save(state);
    wrangler(["deploy", "--config", config, "--strict"], account);
    // Wrangler accepts the secret on stdin. No secret file or argument is created.
    wrangler(["secret", "put", "API_KEY", "--config", config], account, secret + "\n");
    state.deployed = true; state.version = version; save(state);
  }
  // Recheck DNS and routes immediately before any routing change. Deployment
  // may have taken long enough for another administrator to change the zone.
  const [freshDns, freshSettings, freshRules, freshCatchAll] = await Promise.all([
    list(zonePath + "/dns_records?name=" + encodeURIComponent(domain)),
    api(zonePath + "/email/routing").then(x => x.result),
    list(zonePath + "/email/routing/rules"),
    api(zonePath + "/email/routing/rules/catch_all").then(x => x.result),
  ]);
  checkRouting({ dns: freshDns, settings: freshSettings, rules: freshRules, catchAll: freshCatchAll, state });
  if (!freshSettings.enabled) {
    state.routingRequested = true; save(state);
    await api(zonePath + "/email/routing/dns", "POST", { name: domain });
  }
  if (!freshCatchAll?.enabled) {
    state.routingRequested = true; save(state);
    await api(zonePath + "/email/routing/rules/catch_all", "PUT", {
      enabled: true, matchers: [{ type: "all" }], actions: [{ type: "worker", value: [state.worker] }],
    });
  }
  const endpoint = "https://" + state.worker + "." + subdomain.subdomain + ".workers.dev";
  const response = await fetch(endpoint + "/v1/connection", {
    headers: { Authorization: "Bearer " + secret }, redirect: "error", signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new SetupError("Gateway is not ready. Check deployment and routing before retrying.");
  const proof = await response.json();
  if (!proof.verified || !proof.inbound) { console.log("Send a harmless message to probe@" + domain + " from a mailbox you control, then rerun. Archipelago is not connected yet."); return; }
  const app = new AgentMail();
  try { await app.connect(endpoint, secret); } finally { app.close(); }
  console.log("Verified and connected to Archipelago. The gateway key is stored in macOS Keychain.");
}
try { await main(); } catch (error) {
  // Errors from fetch and subprocesses can contain sensitive values. Print only our own messages.
  console.error(error instanceof SetupError ? error.message : "Setup failed. Review the provider state before retrying.");
  process.exitCode = 1;
} finally {
  if (lock) { closeSync(lock.fd); rmSync(lock.path, { force: true }); }
}
