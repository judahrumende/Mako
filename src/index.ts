#!/usr/bin/env node
import { createRequire } from "node:module";
import { agentDirectory, fleetDirectory, initializeAgent, loadAgent, setUnattended, stateFile } from "./local-config.js";
import { createDatabase } from "./state/database.js";
import { OPENROUTER_MODEL } from "./inference/openrouter.js";
import { readUsage, reconcileUsage, usageToReview, jobAttempts } from "./state/provider-usage.js";
import { JobStore } from "./state/jobs.js";
import { agentIds } from "./fleet-paths.js";
import { withHostAuthority } from "./host-authority.js";
import { observePath } from "./state/connectivity.js";
import { systemNetwork } from "./network-path.js";
import { fleetPaused, pauseFleet, requireExecutionHost } from "./state/fleet-state.js";
import { approvedModelSpending } from "./inference/approved-model-spending.js";

const { version } = createRequire(import.meta.url)("../package.json");

function inspect(id: string) {
  const directory = agentDirectory(id);
  const config = loadAgent(directory);
  const { name, dailyLimitNanos, lifetimeLimitNanos } = config;
  const monetary = approvedModelSpending(config).monetary;
  const db = createDatabase(stateFile(directory));
  try {
    const jobs = new JobStore(db.raw, false);
    const paused = [fleetPaused() && "Fleet paused", jobs.pauseReason()].filter(Boolean).join(" · ") || undefined;
    const running = jobs.running();
    const next = jobs.next();
    return {
      id, name, state: running ? "running" : paused ? "paused" : "waiting", paused,
      runningJob: running?.id, nextJob: next?.id, dueAt: next ? new Date(next.dueAt).toISOString() : null,
      spend: readUsage(db.raw), today: readUsage(db.raw, new Date().toISOString().slice(0, 10)),
      ...(monetary?.provider !== "openai" ? { dailyLimitNanos, lifetimeLimitNanos } : {
        monthlyLimitNanos: monetary.budget.monthlyLimitNanos,
        month: readUsage(db.raw, `${new Date().toISOString().slice(0, 7)}-01`),
        ...(monetary.budget.approvedPlanLimitNanos === undefined ? {} : { approvedPlanLimitNanos: monetary.budget.approvedPlanLimitNanos }),
      }),
      needsReview: db.raw.prepare("SELECT COUNT(*) AS count FROM agent_jobs WHERE state = 'needs_review'").pluck().get(),
    };
  } finally {
    db.close();
  }
}

async function main(args: string[]): Promise<void> {
  const [command, id, value] = args;
  if (command === "host") return hostCommand(args.slice(1));
  const inspection = !command || ["--help", "-h", "--version", "-v", "list", "inspect", "jobs", "job", "schedules", "spend", "revenue"].includes(command)
    || (command === "skills" && !value)
    || (command === "orders" && (value === "list" || value === "show"))
    || (command === "pilot" && (["list", "show", "compare", "due"].includes(id) || (id === "prepare" && args.length === 3)));
  if (inspection) { requireExecutionHost({ inspection }); return run(args); }
  return withHostAuthority(async () => {
    requireExecutionHost();
    if (process.env.ARCHIPELAGO_FIXTURE_URL || !["work", "supervise", "orders"].includes(command)) return run(args);
    observePath(systemNetwork.online());
    const stop = systemNetwork.watch(observePath);
    try { await run(args); } finally { stop(); }
  });
}

async function hostCommand(args: string[]) {
  const handover = await import("./host-handover.js");
  const [command, file, destination] = args;
  if (command === "prepare-network" && file && destination && args.length === 3) {
    const { prepareNetworkCoordinator } = await import("./host-network.js");
    await prepareNetworkCoordinator(file, destination); return;
  }
  if (command === "publish" && file && args.length === 2) {
    const { publishCoordinator } = await import("./host-network.js");
    await publishCoordinator(file); return;
  }
  if (command === "serve" && file && args.length === 6) {
    const { serveCoordinator } = await import("./host-network.js");
    const port = Number(args[5]);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port.");
    serveCoordinator(file, args[2], args[3], args[4], port); return;
  }
  if (command === "leases" && file && args.length === 2) {
    const { listNetworkLeases } = await import("./host-network.js");
    console.log(JSON.stringify(listNetworkLeases(file))); return;
  }
  if (command === "clear-lease" && file && destination && args[3] === "--host-fenced" && args.length === 4) {
    const { clearNetworkLease } = await import("./host-network.js");
    console.log(clearNetworkLease(file, destination)); return;
  }
  let result: unknown;
  if (command === "status" && args.length === 1) result = await handover.hostStatus();
  else if (command === "enroll" && file && args.length === 2) result = handover.enrollHost(file);
  else if (command === "invite" && args.length === 1) result = await handover.inviteHost();
  else if (command === "pair" && args.length === 1) {
    const { readFileSync } = await import("node:fs");
    result = await handover.acceptHost(readFileSync(0, "utf8").trim());
  }
  else if (command === "quiesce" && args.length === 1) await handover.quiesceHost();
  else if (command === "export" && file && args.length === 2) await handover.exportHostBundle(file);
  else if (command === "restore" && file && destination && args.length === 3) await handover.restoreHostBundle(file, destination);
  else if (command === "transfer" && args.length === 1) result = await handover.transferHost();
  else if (command === "activate" && args.length === 1) await handover.activateHost();
  else if (command === "cancel" && args.length === 1) await handover.cancelHandover();
  else if (command === "reconnect" && args.length === 1) {
    const { startHostReconnect } = await import("./host-reconnect.js");
    await startHostReconnect();
  }
  else throw new Error("Use host status|enroll COORDINATOR|invite|pair (stdin)|quiesce|export FILE|restore FILE NEW_HOME|transfer|activate|cancel|reconnect.");
  if (result !== undefined) console.log(typeof result === "string" ? result : JSON.stringify(result));
}

async function run(args: string[]): Promise<void> {
  const [command, id, value, source, file] = args;
  if (command === "pilot") {
    const { runCommercialPilot } = await import("./commercial-pilot-cli.js");
    console.log(JSON.stringify(runCommercialPilot(args.slice(1)), null, 2));
    return;
  }
  if (command === "orders" && id) {
    const { runOrders } = await import("./order-operations.js");
    const result = await runOrders(id, args.slice(2));
    if (result) console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === "revenue") {
    if (id === "--help") {
      console.log("Usage: archipelago revenue [--agent ID]. Manage invoices with the orders command.");
      return;
    }
    const { withFinance } = await import("./manual-finance.js");
    if (id === "--agent") {
      const directory = agentDirectory(value ?? "");
      loadAgent(directory);
      if (value && args.length === 3) {
        console.log(JSON.stringify(withFinance(finance => finance.receipts(value)), null, 2));
        return;
      }
    }
    if (id) throw new Error("Use revenue [--agent ID].");
    console.log(JSON.stringify(withFinance(finance => finance.budget()), null, 2));
    return;
  }
  if (command === "init" && id && value && (!source || source === "--from" && file)) {
    console.log(await initializeAgent(id, value, file));
    return;
  }
  if (command === "work" && id && (!value || value === "--unattended") && !source) {
    const { work } = await import("./agent/worker.js");
    console.log(JSON.stringify(await work(id, value === "--unattended")));
    return;
  }
  if (command === "fleet-pause" || command === "fleet-resume") {
    if (id) throw new Error("Use fleet-pause or fleet-resume without arguments.");
    pauseFleet(command === "fleet-pause");
    return;
  }
  if (command === "unattended" && id) {
    const disable = value === "off" && !source;
    const monthly = args.length === 5 && file === "--provider-limits-set" &&
      [value, source].every(argument => argument && /^\d+$/.test(argument));
    const legacy = args.length === 6 && args[5] === "--provider-limits-set" &&
      [value, source, file].every(argument => argument && /^\d+$/.test(argument));
    if (!disable && !monthly && !legacy) {
      throw new Error("Use unattended ID MONTHLY_NANOS REQUEST_NANOS --provider-limits-set for OpenAI, DAILY_NANOS LIFETIME_NANOS REQUEST_NANOS for OpenRouter, or unattended ID off.");
    }
    const { withWorkerLock } = await import("./dispatch-lock.js");
    const directory = agentDirectory(id);
    loadAgent(directory);
    const saved = await withWorkerLock(directory, async () => {
      setUnattended(directory, disable ? undefined : monthly ? {
        monthlyLimitNanos: Number(value), maxRequestNanos: Number(source),
      } : {
        dailyLimitNanos: Number(value), lifetimeLimitNanos: Number(source), maxRequestNanos: Number(file),
      });
      return true;
    });
    if (!saved) throw new Error("A worker is active. Try again after it completes.");
    return;
  }
  if (command === "supervise" && (!id || id === "--once") && !value) {
    const { supervise } = await import("./supervisor.js");
    return supervise(id === "--once");
  }
  if (command === "list" && !id) {
    console.log(JSON.stringify(agentIds().map(agent => {
      try { return inspect(agent); } catch { return { id: agent, state: "unavailable" }; }
    }), null, 2));
    return;
  }
  if (command === "inspect" && id && !value) {
    console.log(JSON.stringify(inspect(id), null, 2));
    return;
  }
  const agentActions = new Set(["jobs", "enqueue", "message", "pause", "resume", "spend", "review", "reconcile-usage",
    "schedule", "schedule-stop", "schedules", "job", "skills"]);
  if (id && agentActions.has(command)) {
    const directory = agentDirectory(id);
    loadAgent(directory);
    const db = createDatabase(stateFile(directory));
    try {
      const jobs = new JobStore(db.raw, false);
      switch (command) {
        case "jobs": console.log(JSON.stringify(jobs.recent(), null, 2)); break;
        case "job": {
          const job = jobs.get(value ?? "");
          if (!job) throw new Error("Job not found.");
          console.log(JSON.stringify({ ...job, attempts: jobAttempts(db.raw, job.id) }, null, 2));
          break;
        }
        case "schedule":
          if (!value || !source || !/^\d+$/.test(source) || !file) {
            throw new Error("Use schedule ID TASK INTERVAL_MINUTES PROMPT.");
          }
          jobs.schedule(value, file, Number(source) * 60_000, Date.now());
          break;
        case "schedule-stop": jobs.stopSchedule(value ?? ""); break;
        case "schedules": console.log(JSON.stringify(jobs.schedules(), null, 2)); break;
        case "skills": {
          const { LearnedSkills } = await import("./agent/learned-skills.js");
          const skills = new LearnedSkills(db.raw, false);
          if (!value) console.log(JSON.stringify(skills.list(), null, 2));
          else if (source === "off" || (source && /^[1-9]\d*$/.test(source))) {
            skills.select(value, source === "off" ? null : Number(source));
          } else throw new Error("Use skills ID [TASK VERSION|off].");
          break;
        }
        case "enqueue":
          if (!value || source && (source !== "--at" || !file || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(file))) {
            throw new Error("Use enqueue ID PROMPT [--at ISO_TIME_WITH_ZONE].");
          }
          console.log(jobs.enqueue(value, file ? Date.parse(file) : undefined));
          break;
        case "message": console.log(jobs.message(id, value ?? "")); break;
        case "pause":
        case "resume": jobs.changePause(id, command, value); break;
        case "spend": console.log(JSON.stringify({ ...readUsage(db.raw), review: usageToReview(db.raw) }, null, 2)); break;
        case "review":
          if (!value || (source !== "succeeded" && source !== "failed")) throw new Error("Use review ID JOB succeeded|failed.");
          jobs.review(value, source);
          break;
        case "reconcile-usage":
          if (!value || !source || !/^\d+$/.test(source)) throw new Error("Use reconcile-usage ID ATTEMPT COST_NANOS STATEMENT_LINE.");
          reconcileUsage(db.raw, value, Number(source), 0, file);
          break;
      }
    } finally {
      db.close();
    }
    return;
  }
  if (command === "--version" || command === "-v") {
    console.log(`Archipelago v${version}`);
    return;
  }
  if (command && command !== "--help" && command !== "-h") throw new Error("See archipelago --help.");
  const { ordersUsage } = await import("./order-operations.js");
  const { pilotUsage } = await import("./commercial-pilot-cli.js");
  console.log(`Archipelago v${version} (${OPENROUTER_MODEL})

  archipelago init ID INSTRUCTIONS [--from STATE_DB]
  archipelago enqueue ID PROMPT [--at ISO_TIME]
  archipelago message ID TEXT
  archipelago jobs ID
  archipelago job ID JOB
  archipelago schedule ID TASK INTERVAL_MINUTES PROMPT
  archipelago schedules ID
  archipelago schedule-stop ID TASK
  archipelago skills ID [TASK VERSION|off]
  archipelago unattended ID MONTHLY_NANOS REQUEST_NANOS --provider-limits-set
  archipelago unattended ID DAILY_NANOS LIFETIME_NANOS REQUEST_NANOS --provider-limits-set
  archipelago unattended ID off
  archipelago fleet-pause | fleet-resume
  archipelago list
  archipelago inspect ID
  archipelago spend ID
  archipelago pause ID [agent|business]
  archipelago resume ID [agent|business|recovery]
  archipelago review ID JOB succeeded|failed
  archipelago reconcile-usage ID ATTEMPT COST_NANOS STATEMENT_LINE
  archipelago work ID
  archipelago supervise [--once]
  archipelago revenue [--agent ID] --help
  archipelago ${ordersUsage}
  archipelago ${pilotUsage}`);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Archipelago failed.");
  process.exitCode = 1;
});
