import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { financeStore } from "../dist/manual-finance.js";
import { executionCapacity, withFleetLock } from "../dist/dispatch-lock.js";
import { createDatabase } from "../dist/state/database.js";
import { WorkingMemoryManager } from "../dist/memory/working.js";
import { closeLoopback, listenLoopback, sendChatCompletion, toolCall } from "./verification-fixture.mjs";
import { waitForFleetOverlap } from "./fleet-verification-gate.mjs";

const exec = promisify(execFile);
const home = mkdtempSync(join(tmpdir(), "archipelago-verify-"));
const entry = resolve("dist/index.js");
const guard = join(home, "block-egress.mjs");
writeFileSync(guard, `
  if (process.env.FIXTURE_NOW) {
    const now = Date.now;
    const offset = Number(process.env.FIXTURE_NOW) - now();
    Date.now = () => now() + offset;
  }
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (new URL(String(input)).hostname !== '127.0.0.1') throw Error('Test blocked non-loopback traffic');
    return original(input, init);
  };
`);
let requests = 0;
let crashedRequest;
let earlyActive = 0;
let peakActive = 0;
let fleetGate;
let fleetOverlap;
let fleetOverlapping;
const fleetInFlight = new Set();
let rejectedOnce = false;
const answered = new Set();
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, "/api/v1/chat/completions");
    assert.equal(request.headers.authorization, "Bearer local-fixture");
    const payload = JSON.parse(await new Response(request).text());
    assert.equal(payload.model, "z-ai/glm-5.3-flash");
    const number = ++requests;
    const prompt = payload.messages.findLast(message => message.role === "user").content;
    respondedToCrash(prompt);
    if (prompt.includes("uncertain action")) return;
    if (prompt.includes("reject credentials") && !rejectedOnce) {
      rejectedOnce = true;
      response.writeHead(401).end();
      return;
    }
    const tool = (name, args) => toolCall(name, args, `tool-${number}-${name}`);
    let calls;
    if (prompt.includes("request a purchase") && !payload.messages.some(message => message.role === "tool")) {
      assert.ok(payload.tools.some(tool => tool.function.name === "request_purchase"));
      calls = [tool("request_purchase", {
        merchant: "Fixture Data", checkout: "https://example.com/checkout",
        reason: "Needed for a follow-up report.", amountCents: 100, expectedRevenueCents: 300,
      })];
    }
    if (prompt.includes("write alpha") || prompt.includes("write beta")) {
      if (prompt.includes("write beta")) assert.ok(payload.messages.some(message => message.content?.includes("imported memory sentinel")));
      const key = prompt.includes("write alpha") ? "alpha" : "beta";
      if (!answered.has(key)) {
        answered.add(key);
        calls = [tool("write_file", { path: "result.txt", content: key })];
        if (key === "alpha") calls.push(tool("schedule_followup", { delay_minutes: 5, prompt: "Review alpha later." }));
      } else {
        assert.ok(payload.messages.some(message => message.role === "tool" && message.tool_call_id.startsWith("tool-")));
      }
    }
    if (!calls) {
      earlyActive++;
      peakActive = Math.max(peakActive, earlyActive);
      const fleetAgent = /^\[creator\] fleet fixture ([a-z0-9-]+)(?: |$)/.exec(prompt)?.[1];
      if (fleetAgent) {
        assert.ok(!fleetInFlight.has(fleetAgent), `Agent ${fleetAgent} ran two requests at once.`);
        fleetInFlight.add(fleetAgent);
        if (fleetInFlight.size >= 2) fleetOverlap();
        if (await waitForFleetOverlap(fleetOverlapping, 1000)) await fleetGate;
        await delay(150);
        fleetInFlight.delete(fleetAgent);
      } else await delay(25);
      earlyActive--;
    }
    sendChatCompletion(response, {
      id: `fixture-${number}`, model: payload.model, usage: { prompt_tokens: 91, completion_tokens: 10, cost: 0.000012345 },
      message: calls ? { content: null, tool_calls: calls } : { content: "Done." },
    });
  } catch (error) {
    console.error(error);
    response.writeHead(400).end();
  }
});

function respondedToCrash(prompt) {
  if (prompt.includes("uncertain action")) crashedRequest?.();
}

const env = {
  ARCHIPELAGO_HOME: home,
  NODE_OPTIONS: `--import ${guard}`,
};
const runCli = async (settings, ...args) => (await exec(process.execPath, [entry, ...args], {
  env: { ...env, ...settings }, timeout: 60_000,
})).stdout.trim();
const cli = (...args) => runCli({}, ...args);
const work = async id => JSON.parse(await cli("work", id)).state;
const jobs = async id => JSON.parse(await cli("jobs", id));

async function waitForConcurrentCapacity() {
  const deadline = Date.now() + 60_000;
  while (executionCapacity(home).limit < 2) {
    if (Date.now() >= deadline) throw new Error("Host capacity stayed below two slots during fleet verification.");
    await delay(1000);
  }
}

async function collectSuccesses(output, expected) {
  const completed = new Set();
  for await (const line of output) {
    const result = JSON.parse(line);
    // A dispatch can lose a slot or find no work after another dispatch.
    // Neither result establishes completion of a queued job.
    if ((result.state === "busy" || result.state === "idle") && !result.jobId) continue;
    assert.equal(result.state, "succeeded");
    assert.ok(expected.has(result.jobId), `Unexpected completed job ${result.jobId}.`);
    assert.ok(!completed.has(result.jobId), `Job ${result.jobId} completed twice.`);
    completed.add(result.jobId);
    if (completed.size === expected.size) return;
  }
  throw new Error("Supervisor exited before all expected jobs completed.");
}

try {
  env.ARCHIPELAGO_FIXTURE_URL = await listenLoopback(server);
  const legacyPath = join(home, "original.db");
  const legacy = createDatabase(legacyPath);
  legacy.setIdentity("automatonId", "imported-identity");
  new WorkingMemoryManager(legacy.raw).add({ sessionId: "default", content: "imported memory sentinel", contentType: "note" });
  legacy.close();
  await cli("init", "alpha", "Write only the assigned fixture.");
  await cli("init", "beta", "Write only the assigned fixture.", "--from", legacyPath);
  assert.equal(await work("alpha"), "idle");
  assert.equal(requests, 0);
  const idleStart = Date.now();
  assert.equal(await runCli({ FIXTURE_NOW: String(idleStart) }, "supervise", "--once"), "");
  assert.equal(await runCli({ FIXTURE_NOW: String(idleStart + 3_600_000) }, "supervise", "--once"), "");
  assert.equal(requests, 0);
  console.log("Two controlled supervisor scans one simulated hour apart found no due work and made zero inference requests.");

  await cli("enqueue", "alpha", "write alpha");
  await cli("enqueue", "beta", "write beta");
  assert.equal(await work("alpha"), "succeeded");
  assert.equal(await work("beta"), "succeeded");
  assert.equal(readFileSync(join(home, "agents/alpha/workspace/result.txt"), "utf8"), "alpha");
  assert.equal(readFileSync(join(home, "agents/beta/workspace/result.txt"), "utf8"), "beta");
  const imported = createDatabase(join(home, "agents/beta/state.db"));
  try {
    assert.equal(imported.getIdentity("automatonId"), "imported-identity");
    assert.equal(imported.raw.prepare("SELECT SUM(cost_nanos) AS nanos FROM provider_usage").get().nanos, 24_690);
  } finally {
    imported.close();
  }
  assert.equal(existsSync(join(home, "agents/alpha/workspace/original.db")), false);
  const followup = (await jobs("alpha")).find(job => job.trigger === "followup");
  assert.ok(followup.dueAt > Date.now());
  await cli("message", "alpha", "Early operator message");
  assert.equal(await work("alpha"), "succeeded");
  assert.equal((await jobs("alpha")).find(job => job.id === followup.id).state, "queued");
  assert.equal((await jobs("beta")).length, 1);
  assert.equal(await work("alpha"), "idle");
  assert.equal(requests, 5);

  await cli("enqueue", "beta", "uncertain action");
  const entered = new Promise(resolve => { crashedRequest = resolve; });
  const child = spawn(process.execPath, [entry, "work", "beta"], { env, stdio: "ignore" });
  try {
    await Promise.race([entered, once(child, "exit").then(() => { throw Error("Worker exited before the fixture request."); })]);
    // Capacity can change while the beta worker holds its slot.
    assert.ok(["busy", "idle"].includes(await work("alpha")));
    assert.equal(await work("beta"), "busy");
    await cli("enqueue", "alpha", "Independent work during beta's request");
    assert.ok(["busy", "succeeded"].includes(await work("alpha")));
  } finally {
    child.kill("SIGKILL");
    await once(child, "close");
  }
  // The independent job can run once the crashed worker releases its slot.
  if ((await jobs("alpha"))[0].state === "queued") {
    const deadline = Date.now() + 60_000;
    let state;
    do {
      state = await work("alpha");
      if (state !== "busy") break;
      if (Date.now() >= deadline) throw new Error("Host capacity did not return for the independent job.");
      await delay(1000);
    } while (true);
    assert.equal(state, "succeeded");
  }
  assert.equal(await work("beta"), "idle");
  assert.equal((await jobs("beta"))[0].state, "needs_review");
  assert.equal(await work("beta"), "idle");
  assert.equal(requests, 7);
  console.log("Fresh and imported CLI jobs, isolated workspaces, exact spend, early message, preserved continuation, zero idle requests, and uncertain crash recovery passed.");

  const alphaConfig = join(home, "agents/alpha/agent.json");
  const configuration = readFileSync(alphaConfig, "utf8");
  writeFileSync(alphaConfig, JSON.stringify({ ...JSON.parse(configuration), maxTurns: 2 }));
  const bounded = JSON.parse(await runCli({ FIXTURE_NOW: String(followup.dueAt + 1) }, "work", "alpha"));
  assert.equal(bounded.jobId, followup.id);
  assert.equal(bounded.state, "failed");
  assert.match(bounded.error, /chain inference call limit/);
  assert.equal(requests, 7);
  writeFileSync(alphaConfig, configuration);
  console.log("A fresh worker inherited the completed job's two calls and stopped the follow-up before inference.");

  if (process.argv.includes("--fleet") || process.argv.includes("--recovery")) {
    await cli("enqueue", "alpha", "reject credentials");
    assert.equal(await work("alpha"), "queued");
    assert.equal(JSON.parse(await cli("inspect", "alpha")).state, "paused");
    assert.equal(await work("alpha"), "idle");
    assert.equal(requests, 8);
    await cli("resume", "alpha");
    assert.equal(JSON.parse(await cli("inspect", "alpha")).state, "paused");
    assert.equal(await work("alpha"), "idle");
    await cli("resume", "alpha", "recovery");
    assert.equal(JSON.parse(await cli("inspect", "alpha")).state, "waiting");
    assert.equal(await work("alpha"), "succeeded");
    const [usage] = JSON.parse(await cli("spend", "beta")).review;
    await cli("reconcile-usage", "beta", usage.attemptId, "0", "fixture-no-charge");
    await assert.rejects(cli("resume", "beta", "recovery"), /Resolve pending job and charge reviews/);
    await cli("review", "beta", (await jobs("beta"))[0].id, "failed");
    await cli("resume", "beta", "recovery");
    assert.equal(JSON.parse(await cli("inspect", "beta")).state, "waiting");
    console.log("Credential and crash recovery require explicit recovery resume after resolving reviews.");
  }

  if (process.argv.includes("--fleet")) {
    await waitForConcurrentCapacity();
    const baseline = requests;
    // Keep fixture setup bounded even when the fleet has many agents.
    for (let i = 0; i < 18; i++) {
      await cli("init", `fleet-${i}`, "Run only the assigned fixture.");
    }
    const fleet = ["alpha", "beta", ...Array.from({ length: 18 }, (_, i) => `fleet-${i}`)];
    const expected = new Set();
    for (const id of fleet) expected.add(await cli("enqueue", id, `fleet fixture ${id}`));
    expected.add(await cli("enqueue", "alpha", "fleet fixture alpha second"));
    assert.equal(expected.size, fleet.length + 1);
    await cli("pause", "beta");
    assert.equal(JSON.parse(await cli("list")).length, 20);
    peakActive = 0;
    let releaseFleet;
    fleetGate = new Promise(resolve => { releaseFleet = resolve; });
    fleetOverlapping = new Promise(resolve => { fleetOverlap = resolve; });
    const fleetSupervisor = spawn(process.execPath, [entry, "supervise"], { env, stdio: ["ignore", "pipe", "inherit"] });
    const fleetFinished = once(fleetSupervisor, "close");
    const fleetOutput = createInterface({ input: fleetSupervisor.stdout });
    const collected = collectSuccesses(fleetOutput, expected);
    // The supervisor may emit results before the overlap check finishes.
    void collected.catch(() => {});
    let peakWorkers = 0;
    const sample = setInterval(() => {
      const processes = execFileSync("/bin/ps", ["-ax", "-o", "ppid=", "-o", "command="], { encoding: "utf8" });
      const children = processes.split("\n").filter(line => {
        const [parent, ...command] = line.trim().split(/\s+/);
        return Number(parent) === fleetSupervisor.pid && command.join(" ").includes("dist/index.js work ");
      });
      peakWorkers = Math.max(peakWorkers, children.length);
    }, 250);
    try {
      await Promise.race([fleetOverlapping, delay(60_000, undefined, { ref: false }).then(() => {
        throw new Error("Independent workers did not reach the provider simultaneously.");
      })]);
      assert.equal(fleetInFlight.has("beta"), false);
      assert.equal((await jobs("beta"))[0].state, "queued");
      await cli("resume", "beta");
      releaseFleet();
      await Promise.race([collected, delay(120_000, undefined, { ref: false }).then(() => {
        throw new Error("Fleet supervisor did not finish the fixture jobs.");
      })]);
    } finally {
      releaseFleet();
      clearInterval(sample);
      fleetSupervisor.kill("SIGTERM");
      await fleetFinished;
      fleetOutput.close();
    }
    await cli("supervise", "--once");
    assert.equal(requests - baseline, fleet.length + 1);
    assert.ok(peakActive >= 2 && peakActive <= 4);
    assert.ok(peakWorkers >= 2 && peakWorkers <= 4);
    console.log("20 configured agents made overlapping provider requests with up to four workers, one job per agent, and a paused agent stayed queued until resumed.");

    const due = Date.now() + 1000;
    const timerJob = await cli("enqueue", "alpha", "resident timer fixture", "--at", new Date(due).toISOString());
    const supervisor = spawn(process.execPath, [entry, "supervise"], { env, stdio: ["ignore", "pipe", "inherit"] });
    const finished = once(supervisor, "close");
    const output = createInterface({ input: supervisor.stdout });
    try {
      await Promise.race([
        collectSuccesses(output, new Set([timerJob])).then(() => {
          assert.ok(Date.now() >= due);
        }),
        delay(60_000, undefined, { ref: false }).then(() => { throw new Error("Resident supervisor missed the fixture."); }),
        finished.then(() => { throw new Error("Resident supervisor exited early."); }),
      ]);
    } finally {
      supervisor.kill("SIGTERM");
      await finished;
      output.close();
    }
    assert.equal(requests - baseline, fleet.length + 2);
    console.log("Resident supervisor ran a future job at its due time and shut down on SIGTERM.");
  }

  if (process.argv.includes("--reports") || process.argv.includes("--catalog-reports")) {
    const catalog = process.argv.includes("--catalog-reports");
    const id = "report-pilot";
    const orderId = "pilot-01";
    const recipient = "customer-fixture";
    const offer = join(home, `agents/${id}/report-offer.json`);
    await cli("init", id, "Write only the assigned fixture.");
    const bank = { name: "Fixture Owner", bsb: "032001", accountNumber: "123456" };
    const financeDb = new Database(join(home, "manual-finance.db"));
    try { financeStore(financeDb).saveBank(bank); } finally { financeDb.close(); }
    const terms = {
      optedIn: true, recipient, amountAud: "12.50",
      ...(catalog ? { kind: "catalog", maxDirectCostAud: "8" } : { prompt: "Write a private pilot report." }),
    };
    const writeOffer = data => writeFileSync(offer, JSON.stringify(data), { mode: 0o600 });
    writeOffer(terms);
    const workspace = join(home, `agents/${id}/workspace`);
    const before = join(workspace, "catalog-before.json");
    const after = join(workspace, "catalog-after.json");
    const expected = JSON.stringify([
      { sku: "REMOVE", beforeCents: 200, afterCents: null },
      { sku: "UPDATE", beforeCents: 100, afterCents: 120 },
      { sku: "ADD", beforeCents: null, afterCents: 40 },
    ]);
    const order = async (...args) => JSON.parse(await cli("orders", id, ...args));
    const initialRequests = requests;
    if (catalog) {
      writeFileSync(before, '{"UPDATE":100,"REMOVE":200,"SAME":600}');
      writeFileSync(after, '{"UPDATE":120,"ADD":40,"SAME":600}');
      writeOffer({ ...terms, maxDirectCostAud: "12.50" });
      await assert.rejects(order("accept", orderId), /price must exceed/);
      await assert.rejects(order("show", orderId), /not found/);
      writeOffer(terms);
      writeFileSync(after, '{"UPDATE":120,"UPDATE":125}');
      await assert.rejects(order("accept", orderId), /unique SKUs/);
      writeFileSync(after, '{"UPDATE":120,"ADD":40,"SAME":600}');
    }
    const accepted = await order("accept", orderId);
    if (catalog) {
      assert.equal(accepted.catalog.projectedContributionCents, 450);
      writeFileSync(after, '{"UPDATE":999}');
      await assert.rejects(order("accept", orderId), /different terms/);
    }
    const invoice = await order("invoice", orderId);
    assert.deepEqual(invoice, { orderId, reference: accepted.invoiceId, currency: "AUD", amountCents: 1250, bank });
    assert.match(invoice.reference, /^AP[A-F0-9]{14}$/);
    const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await assert.rejects(order("confirm-payment", orderId, "fixture-deposit", "12.49", date), /match the invoice total/);
    assert.deepEqual(await jobs(id), []);
    await withFleetLock(home, "reports", async () => {
      await assert.rejects(order("retry", orderId), /another report delivery check/i);
    });
    const confirm = () => order("confirm-payment", orderId, "fixture-deposit", "12.50", date);
    const queued = await confirm();
    assert.equal(queued.state, "queued");
    const revenueDb = new Database(join(home, `agents/${id}/bank-orders.db`));
    try {
      assert.equal(revenueDb.prepare("UPDATE bank_report_orders SET jobId = NULL WHERE id = ?").run(orderId).changes, 1);
    } finally {
      revenueDb.close();
    }
    assert.equal((await order("show", orderId)).state, "paid");
    assert.equal((await confirm()).jobId, queued.jobId);
    assert.equal((await jobs(id)).length, 1);
    assert.equal(requests, initialRequests);
    if (catalog) {
      const state = createDatabase(join(home, `agents/${id}/state.db`));
      try {
        const output = state.raw.prepare("UPDATE agent_jobs SET output = ? WHERE id = ?");
        assert.equal(output.run("Plausible but wrong", queued.jobId).changes, 1);
        await assert.rejects(order("prepare-delivery", orderId), /does not match the verified catalog report/);
        assert.equal(output.run(expected, queued.jobId).changes, 1);
      } finally {
        state.close();
      }
    } else {
      await assert.rejects(order("prepare-delivery", orderId), /successful report job/);
      assert.equal(await work(id), "succeeded");
    }
    await assert.rejects(order("record-delivery", orderId, "early"), /prepare manual delivery/);
    const delivery = await order("prepare-delivery", orderId);
    assert.deepEqual(delivery, { id: orderId, recipient, artifact: catalog ? expected : "Done." });
    assert.deepEqual(await order("prepare-delivery", orderId), delivery);
    const receipt = "fixture-message-1";
    assert.equal((await order("record-delivery", orderId, receipt)).state, "delivered");
    assert.equal((await order("record-delivery", orderId, receipt)).deliveryReceipt, receipt);
    await assert.rejects(order("record-delivery", orderId, "other-message"), /conflicting receipts/i);
    await assert.rejects(order("prepare-delivery", orderId), /already delivered/);
    const shown = await order("show", orderId);
    assert.deepEqual(shown.usage, { requests: catalog ? 0 : 1, knownCostNanos: catalog ? 0 : 12_345, unknownCosts: 0 });
    const revenue = JSON.parse(await cli("revenue", "--agent", id));
    assert.equal(revenue.length, 1);
    assert.equal(revenue[0].amountCents, 1250);
    assert.equal(requests - initialRequests, catalog ? 0 : 1);
    console.log(catalog
      ? "Catalog report CLI enforced the cost ceiling, recorded a Westpac deposit, rejected altered output, and delivered pinned data with zero inference."
      : "Paid report CLI recorded a Westpac deposit, queued one job, captured its cost, and recorded one manual delivery receipt.");
    if (!catalog) {
      await cli("enqueue", id, "Request a follow-up: request a purchase");
      assert.equal(await work(id), "succeeded");
      const purchases = new Database(join(home, "manual-finance.db"));
      let purchaseId;
      try {
        const finance = financeStore(purchases);
        assert.equal(finance.purchases().length, 1);
        const [request] = finance.purchases();
        purchaseId = request.id;
        assert.equal(request.status, "pending");
        assert.equal(finance.budget().committedCents, 0);
        finance.saveBudget({ seedCents: 1000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
        assert.equal(finance.decide(request.id, "approved").status, "approved");
        assert.equal(finance.budget().committedCents, 100);
      } finally {
        purchases.close();
      }
      const scratch = mkdtempSync(join(tmpdir(), "archipelago-restore-"));
      try {
        const backup = join(scratch, "backup");
        const restored = join(scratch, "restored");
        const runBackup = async (...args) => exec(process.execPath, [resolve("scripts/backup-restore.mjs"), ...args], {
          env,
          timeout: 15_000,
        });
        const workspaceFile = `agents/${id}/workspace/report-notes.txt`;
        writeFileSync(join(home, workspaceFile), "Fixture report notes\n");
        const managedKeys = `agents/${id}/credentials`;
        mkdirSync(join(home, managedKeys), { mode: 0o700 });
        writeFileSync(join(home, managedKeys, "openrouter.key"), "fixture-key", { mode: 0o600 });
        await cli("fleet-pause");
        await runBackup("backup-fleet", home, backup);
        await runBackup("restore-fleet", backup, restored);
        const restoredCli = async (...args) => JSON.parse(await runCli({ ARCHIPELAGO_HOME: restored }, ...args));
        assert.deepEqual(await restoredCli("jobs", id), await jobs(id));
        assert.deepEqual(await restoredCli("orders", id, "show", orderId), shown);
        assert.deepEqual(await restoredCli("revenue", "--agent", id), revenue);
        const restoredFinance = new Database(join(restored, "manual-finance.db"), { fileMustExist: true });
        try {
          assert.equal(financeStore(restoredFinance).budget().committedCents, 100);
          assert.equal(financeStore(restoredFinance).purchases()[0].status, "approved");
        } finally {
          restoredFinance.close();
        }
        assert.equal(readFileSync(join(restored, workspaceFile), "utf8"), "Fixture report notes\n");
        assert.ok(existsSync(join(restored, "automation.paused")));
        assert.ok(!existsSync(join(backup, managedKeys)));
        assert.ok(!existsSync(join(restored, managedKeys)));
        await assert.rejects(runBackup("restore-fleet", backup, restored), /destination already exists/i);
        const damagedRestore = join(scratch, "damaged-restore");
        writeFileSync(join(backup, workspaceFile), "Changed after backup\n");
        await assert.rejects(runBackup("restore-fleet", backup, damagedRestore), /does not match its manifest/i);
        assert.ok(!existsSync(damagedRestore));
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
      const originalFinance = new Database(join(home, "manual-finance.db"), { fileMustExist: true });
      try {
        assert.equal(financeStore(originalFinance).decide(purchaseId, "paid", 100).status, "paid");
      } finally {
        originalFinance.close();
      }
      console.log("The worker proposed one purchase without spending; owner approval reserved the amount and manual payment recorded it once.");
      console.log("Fleet restore preserved jobs, delivery and deposit records, purchase reservations, workspace files, and the pause marker. It excluded credentials and rejected corruption and overwrite.");
    }
  }
} finally {
  try {
    await closeLoopback(server);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
