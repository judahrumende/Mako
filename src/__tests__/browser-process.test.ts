import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { inspectPrivateState } from "../host-private-state.js";

function message(child: ChildProcess): Promise<any> {
  return Promise.race([
    once(child, "message").then(([value]) => value),
    once(child, "exit").then(([code]) => { throw Error("Fixture exited: " + code); }),
  ]);
}

it("shows and controls a separately running worker browser through the dashboard", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "browser-process-"));
  const env = { ...process.env, ARCHIPELAGO_HOME: home, ARCHIPELAGO_BROWSER_ISOLATION: "local", ARCHIPELAGO_ALLOW_PAID: "0", ARCHIPELAGO_FIXTURE_URL: "http://127.0.0.1:1" };
  const auxiliary = mkdtempSync(path.join(tmpdir(), "browser-handover-"));
  const old = process.env.ARCHIPELAGO_HOME;
  process.env.ARCHIPELAGO_HOME = home;
  const children: ChildProcess[] = [];
  const start = (role: string) => {
    const child = fork(new URL("./fixtures/browser-process.ts", import.meta.url), [role], {
      execArgv: ["--import", "tsx"], env, stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    children.push(child);
    return child;
  };
  try {
    await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Inspect a catalogue", openRouterKey: "fixture" });
    const worker = start("worker");
    await message(worker);
    // A live browser owns the relay and active.lock. Handover cannot snapshot
    // its private state while that process can still act.
    expect(() => inspectPrivateState(home)).toThrow(/Browser is active/);
    const dashboard = start("dashboard");
    const { port } = await message(dashboard);
    const origin = "http://127.0.0.1:" + port;
    const url = origin + "/api/agent-screen/alpha";
    const view = await (await fetch(url)).json() as any;
    expect(view).toMatchObject({ jobId: "separate-process", status: "live", site: "https://catalogue.example.com" });
    const client = crypto.randomUUID();
    const post = (action: string, extra = {}) => fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ client, jobId: view.jobId, generation: view.generation, action, ...extra }),
    });
    expect((await fetch(url + "?job=other&frame=" + view.generation)).status).toBe(404);
    expect((await fetch(url + "?job=" + view.jobId + "&frame=" + view.generation)).status).toBe(200);
    expect((await post("takeover")).status).toBe(200);
    expect((await post("takeover", { client: crypto.randomUUID() })).status).toBe(409);
    expect((await post("input", { client: crypto.randomUUID(), input: { type: "click", x: 50, y: 50 } })).status).toBe(409);
    expect((await post("input", { input: { type: "click", x: 50, y: 50 } })).status).toBe(200);
    const teaching = await (await post("teach-start")).json() as { teachingId: string };
    expect((await post("input", { input: { type: "click", x: 50, y: 50 } })).status).toBe(200);
    expect((await post("teach-end", { teachingId: teaching.teachingId })).status).toBe(200);
    expect((await post("save-guide", { teachingId: teaching.teachingId, client: crypto.randomUUID() })).status).toBe(409);
    expect((await post("save-guide", { teachingId: teaching.teachingId })).status).toBe(200);
    expect((await post("handback")).status).toBe(200);
    worker.send("inspect");
    expect((await message(worker)).result).toContain("123");
    worker.send("sensitive");
    expect((await message(worker)).result).not.toContain("fixture-secret");
    const sensitive = await (await fetch(url)).json() as any;
    expect(sensitive.sensitive).toBe(true);
    expect((await fetch(url + "?job=" + view.jobId + "&frame=" + sensitive.generation)).status).toBe(409);
    expect((await fetch(url + "?job=" + view.jobId + "&frame=" + view.generation)).status).toBe(409);
    // The private listener rejects unauthenticated requests and foreign browser origins.
    const descriptor = JSON.parse(readFileSync(path.join(home, "browser/viewer.json"), "utf8"));
    const relay = "http://127.0.0.1:" + descriptor.port + "/viewer";
    const rpc = (body: unknown, headers: Record<string, string> = {}) => fetch(relay, {
      method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    expect((await rpc({ op: "view", agentId: "alpha" })).status).toBe(403);
    const auth = { authorization: "Bearer " + descriptor.secret };
    expect((await rpc({ op: "view", agentId: "alpha" }, { ...auth, origin: "https://other.invalid" })).status).toBe(403);
    expect(await (await rpc({ op: "view", agentId: "beta" }, auth)).json()).toBeNull();
    expect((await rpc({ op: "control", action: "takeover", client,
      scope: { agentId: "alpha", jobId: "other", generation: sensitive.generation } }, auth)).status).toBe(409);
    worker.send("replace");
    await message(worker);
    const replacement = await (await fetch(url)).json() as any;
    expect(replacement).toMatchObject({ jobId: "replacement-job", control: "agent" });
    expect((await post("takeover")).status).toBe(409);
    expect((await post("input", { input: { type: "click", x: 50, y: 50 } })).status).toBe(409);
    const take = await post("takeover", { jobId: replacement.jobId, generation: replacement.generation });
    expect(take.status).toBe(200);
    // A vanished dashboard must leave the worker waiting for explicit handback.
    const exited = once(dashboard, "exit");
    dashboard.send("close");
    await exited;
    await new Promise(resolve => setTimeout(resolve, 13000));
    worker.send("state");
    expect((await message(worker)).view).toMatchObject({ control: "waiting", status: "paused" });
    const { enrollHost, inviteHost, acceptHost, quiesceHost, exportHostBundle } = await import("../host-handover.js");
    enrollHost(path.join(auxiliary, "coordinator.db"));
    const invitation = await inviteHost();
    const staging = path.join(auxiliary, "staging");
    mkdirSync(staging);
    process.env.ARCHIPELAGO_HOME = staging;
    await acceptHost(invitation);
    process.env.ARCHIPELAGO_HOME = home;
    await quiesceHost();
    await expect(exportHostBundle(path.join(auxiliary, "transfer.enc"))).rejects.toThrow(/browser/i);
    const workerExited = once(worker, "exit");
    worker.send("close");
    await workerExited;
    expect(inspectPrivateState(home).files).toContain("browser/records.db");
    expect(() => readFileSync(path.join(home, "browser/capacity-owner.json"))).toThrow();
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null && child.connected) {
        const exited = once(child, "exit");
        const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
        child.send("close");
        await exited.catch(() => {});
        clearTimeout(timer);
      }
    }
    if (old === undefined) delete process.env.ARCHIPELAGO_HOME; else process.env.ARCHIPELAGO_HOME = old;
    rmSync(home, { recursive: true, force: true });
    rmSync(auxiliary, { recursive: true, force: true });
  }
}, 60000);
