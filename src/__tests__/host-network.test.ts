import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";

it("runs a TLS coordinator with separate CLI homes and fences an unreachable host", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-network-"));
  const source = path.join(root, "source"), target = path.join(root, "target");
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
      "import {saveBrowserGuide} from './src/browser/screen-history.ts'; saveBrowserGuide('alpha','https://example.com',['Review page']);"],
      { env: { ...env, ARCHIPELAGO_HOME: source }, stdio: "ignore" });
    cli(source, ["enroll", file]);
    const networkFile = path.join(root, "network-coordinator.db");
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
    const holder = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      "import {acquireHostAuthority} from './src/host-authority.ts'; acquireHostAuthority(); console.log('held'); setInterval(()=>{}, 1000);"],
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
    cli(source, ["quiesce"]);
    const bundle = path.join(root, "bundle.enc"), restored = path.join(root, "restored");
    cli(source, ["export", bundle]);
    cli(target, ["restore", bundle, restored]);
    // Discard the cutover acknowledgement, then retry. The source stays fenced.
    cli(source, ["transfer"]);
    expect(() => cli(source, ["transfer"])).toThrow();
    expect(JSON.parse(cli(source, ["status"])).canDispatch).toBe(false);
    expect(JSON.parse(cli(restored, ["status"])).canDispatch).toBe(false);
    cli(restored, ["activate"]);
    expect(JSON.parse(cli(restored, ["status"])).canDispatch).toBe(true);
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
