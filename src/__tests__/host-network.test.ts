import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import Database from "better-sqlite3";

it("runs a TLS coordinator with separate CLI homes and fences an unreachable host", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-network-"));
  const source = path.join(root, "source");
  let target = path.join(root, "target");
  fs.mkdirSync(source); fs.mkdirSync(target);
  const key = path.join(root, "key.pem"), cert = path.join(root, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
    "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "ignore" });
  const env = { ...process.env, NODE_EXTRA_CA_CERTS: cert };
  const cli = (home: string, args: string[], input?: string) => execFileSync(process.execPath,
    ["--import", "tsx", "src/index.ts", "host", ...args], { env: { ...env, ARCHIPELAGO_HOME: home }, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  const file = path.join(root, "coordinator.db");
  let server: ReturnType<typeof spawn> | undefined;
  try {
    execFileSync(process.execPath, ["--import", "tsx", "src/index.ts", "init", "alpha", "Review the fixture."],
      { env: { ...env, ARCHIPELAGO_HOME: source }, stdio: "ignore" });
    execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      "import {startTeaching,appendTeaching,transitionTeaching} from './src/browser/teaching.ts'; const scope={agentId:'alpha',jobId:'fixture'}; const t=startTeaching(scope,'https://example.com'); appendTeaching(scope,t.id,t.site,'Review page'); transitionTeaching(scope,t.id,'end'); transitionTeaching(scope,t.id,'save');"],
      { env: { ...env, ARCHIPELAGO_HOME: source }, stdio: "ignore" });
    cli(source, ["enroll", file]);
    const networkFile = path.join(root, "network-coordinator.db");
    // A staging failure must leave the source able to operate.
    expect(() => cli(source, ["prepare-network", file, path.join(root, "missing", "network.db")])).toThrow();
    expect(JSON.parse(cli(source, ["status"])).canDispatch).toBe(true);
    cli(source, ["prepare-network", file, networkFile]);
    // Simulate interruption after the source fence commits and before the
    // staged image is published. Retrying must resume the same destination.
    const sourceDb = new Database(file, { readonly: true });
    const relocation = sourceDb.prepare("SELECT token FROM network_relocation").get() as { token: string };
    sourceDb.close();
    fs.renameSync(networkFile, networkFile + ".stage-" + relocation.token);
    const stagedDb = new Database(networkFile + ".stage-" + relocation.token);
    stagedDb.exec("CREATE TABLE relocation_pending(enabled INTEGER NOT NULL)");
    stagedDb.close();
    // Interrupt publication after linking but before removing the stage.
    fs.linkSync(networkFile + ".stage-" + relocation.token, networkFile);
    expect(() => cli(source, ["prepare-network", file, path.join(root, "other.db")])).toThrow();
    cli(source, ["prepare-network", file, networkFile]);
    cli(source, ["prepare-network", file, networkFile]);
    server = spawn(process.execPath, ["--import", "tsx", "src/index.ts", "host", "serve", networkFile, cert, key, "127.0.0.1", "0"],
      { env, stdio: ["ignore", "pipe", "pipe"] });
    const address = await new Promise<string>((resolve, reject) => {
      let output = "";
      server!.stdout!.on("data", chunk => { output += chunk; const match = output.match(/https:\/\/127\.0\.0\.1:\d+\/host-rpc/); if (match) resolve(match[0]); });
      server!.once("exit", code => reject(new Error("Coordinator exited " + code)));
    });
    cli(source, ["publish", address]);
    const invite = cli(source, ["invite"]);
    cli(target, ["pair"], invite);
    expect(JSON.parse(cli(target, ["status"])).canDispatch).toBe(false);
    expect(JSON.parse(cli(source, ["status"])).canDispatch).toBe(true);
    const scope = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import {withHostAuthority, hostMayDispatch} from './src/host-authority.ts';
      let detached;
      const inside = await withHostAuthority(async () => {
        detached = new Promise(resolve => setTimeout(() => resolve(hostMayDispatch()), 0));
        return hostMayDispatch();
      });
      console.log(JSON.stringify([inside, await detached]));
    `], { env: { ...env, ARCHIPELAGO_HOME: source }, encoding: "utf8" }));
    // An async callback created inside the lease retains its context, but the
    // context is revoked once the action completes.
    expect(scope).toEqual([true, false]);
    // Both actions have acquired authority before the coordinator is partitioned.
    const actions = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import {withHostAuthority} from './src/host-authority.ts';
      let finish;
      const gate = new Promise(resolve => { finish = resolve; });
      let started = 0;
      const ready = () => { if (++started === 2) process.send('ready'); };
      const success = withHostAuthority(async () => { ready(); await gate; return 'completed'; });
      const failure = withHostAuthority(async () => { ready(); await gate; throw Error('original failure'); });
      const results = Promise.allSettled([success, failure]);
      process.once('message', async () => {
        process.send((await results).map(result => result.status === 'fulfilled'
          ? result.value : result.reason.message));
        process.disconnect();
      });
      process.on('message', () => finish());
    `], { env: { ...env, ARCHIPELAGO_HOME: source }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    const [ready] = await once(actions, "message");
    expect(ready).toBe("ready");
    server.kill(); await once(server, "exit"); server = undefined;
    const result = once(actions, "message");
    const actionsExited = once(actions, "exit");
    actions.send("finish");
    expect((await result)[0]).toEqual(["completed", "original failure"]);
    await actionsExited;
    // Restart the coordinator. The unacknowledged releases remain fenced.
    server = spawn(process.execPath, ["--import", "tsx", "src/index.ts", "host", "serve", networkFile, cert, key, "127.0.0.1", new URL(address).port],
      { env, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.once("data", () => resolve());
      server!.once("exit", code => reject(Error("Coordinator exited " + code)));
    });
    const stranded = JSON.parse(cli(source, ["leases", networkFile])) as Array<{ id: string }>;
    expect(stranded).toHaveLength(2);
    expect(() => cli(source, ["quiesce"])).toThrow();
    for (const lease of stranded) cli(source, ["clear-lease", networkFile, lease.id, "--host-fenced"]);
    const holder = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      "import {acquireDashboardAuthority} from './src/host-authority.ts'; await acquireDashboardAuthority(); console.log('held'); setInterval(()=>{}, 1000);"],
      { env: { ...env, ARCHIPELAGO_HOME: source }, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise<void>((resolve, reject) => {
      holder.stdout!.once("data", () => resolve());
      holder.once("exit", code => reject(new Error("Lease holder exited " + code)));
    });
    expect(() => cli(source, ["quiesce"])).toThrow();
    holder.kill(); await once(holder, "exit");
    const leases = JSON.parse(cli(source, ["leases", networkFile])) as Array<{ id: string }>;
    expect(leases).toHaveLength(1);
    expect(() => cli(source, ["quiesce"])).toThrow();
    // The fixture process has exited, so the coordinator operator can fence its lease.
    cli(source, ["clear-lease", networkFile, leases[0].id, "--host-fenced"]);
    const connectivity = (script: string) => JSON.parse(execFileSync(process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      { env: { ...env, ARCHIPELAGO_HOME: source }, encoding: "utf8" }).trim());
    const outage = connectivity(`
      import {observePath, connectivityStatus} from './src/state/connectivity.ts';
      import {withHostAuthority} from './src/host-authority.ts';
      await withHostAuthority(async () => { observePath(false); observePath(true); console.log(JSON.stringify(connectivityStatus())); });
    `).outage as string;
    const continueOutage = () => connectivity(`
      import {continueOnline} from './src/state/connectivity.ts';
      import {withHostAuthority} from './src/host-authority.ts';
      let result = false;
      try { result = await withHostAuthority(async () => continueOnline('${outage}', () => ({checked:true}), () => true)); } catch {}
      console.log(JSON.stringify(result));
    `);
    // The service preflight rejects an unresolved outage. Simulate the
    // coordinator winning a race after that preflight using its RPC boundary.
    expect(() => cli(source, ["quiesce"])).toThrow();
    connectivity(`
      import {hostIdentity} from './src/host-authority.ts';
      import {remoteCall} from './src/host-network.ts';
      console.log(JSON.stringify(await remoteCall(hostIdentity(), 'quiesce')));
    `);
    expect(continueOutage()).toBe(false);
    cli(source, ["cancel"]);
    expect(continueOutage()).toEqual({ checked: true });
    // Cancellation discards the previous pairing. Pair a fresh fixture target.
    target = path.join(root, "replacement-target"); fs.mkdirSync(target);
    cli(target, ["pair"], cli(source, ["invite"]));
    cli(source, ["quiesce"]);
    const bundle = path.join(root, "bundle.enc"), restored = path.join(root, "restored");
    cli(source, ["export", bundle]);
    cli(target, ["restore", bundle, restored]);
    // Discard the cutover acknowledgement, then retry. The source stays fenced.
    cli(source, ["transfer"]);
    const retry = JSON.parse(cli(source, ["transfer"]));
    expect(retry.epoch).toBeGreaterThan(1);
    expect(continueOutage()).toBe(false);
    expect(JSON.parse(cli(source, ["status"])).canDispatch).toBe(false);
    expect(JSON.parse(cli(restored, ["status"])).canDispatch).toBe(false);
    // Simulate a crash after publishing the manifest and before arming.
    fs.renameSync(path.join(restored, "restore-rehearsal.json"), path.join(restored, "host-restore-manifest.json"));
    cli(restored, ["activate"]);
    expect(JSON.parse(cli(restored, ["status"])).canDispatch).toBe(true);
    // Simulate a lost arm acknowledgement with cleanup still pending.
    const residue = path.join(restored, "host-service-identities.json");
    fs.writeFileSync(residue, "private fixture");
    cli(restored, ["activate"]);
    expect(fs.existsSync(residue)).toBe(false);
    const guide = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      "import {savedBrowserGuide} from './src/browser/screen-history.ts'; console.log(JSON.stringify(savedBrowserGuide('alpha','https://example.com')));"],
      { env: { ...env, ARCHIPELAGO_HOME: restored }, encoding: "utf8" });
    expect(JSON.parse(guide)).toEqual(["Review page"]);
    const back = cli(restored, ["invite"]);
    const staging = path.join(root, "staging"); fs.mkdirSync(staging);
    cli(staging, ["pair"], back);
    cli(restored, ["quiesce"]);
    const returnBundle = path.join(root, "return.enc"), returned = path.join(root, "returned");
    cli(restored, ["export", returnBundle]);
    cli(staging, ["restore", returnBundle, returned]);
    cli(restored, ["transfer"]);
    cli(returned, ["activate"]);
    expect(JSON.parse(cli(returned, ["status"])).canDispatch).toBe(true);
    expect(JSON.parse(cli(restored, ["status"])).canDispatch).toBe(false);
    server.kill(); await once(server, "exit"); server = undefined;
    expect(() => cli(source, ["status"])).toThrow();
  } finally {
    server?.kill(); fs.rmSync(root, { recursive: true, force: true });
  }
}, 120000);
