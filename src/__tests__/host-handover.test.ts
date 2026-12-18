import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { enrollHost, inviteHost, acceptHost, hostStatus } from "../host-handover.js";
import { requireExecutionHost } from "../state/fleet-state.js";

let root: string;
function fixture() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "host-handover-"));
  const source = path.join(root, "source"), target = path.join(root, "target");
  fs.mkdirSync(source); fs.mkdirSync(target);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  return { source, target, coordinator: path.join(root, "authority.db") };
}
afterEach(() => {
  vi.unstubAllEnvs();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

it("pairs a target without granting dispatch authority", () => {
  const { source, target, coordinator } = fixture();
  enrollHost(coordinator);
  const invitation = inviteHost();
  vi.stubEnv("ARCHIPELAGO_HOME", target);
  acceptHost(invitation);
  expect(hostStatus().canDispatch).toBe(false);
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  expect(hostStatus().canDispatch).toBe(true);
  expect(() => requireExecutionHost()).not.toThrow();
});

it("transfers a verified fleet once and keeps the source fenced after a lost acknowledgement", async () => {
  const { source, target, coordinator } = fixture();
  const { initializeAgent } = await import("../local-config.js");
  const { quiesceHost, exportHostBundle, restoreHostBundle, transferHost, activateHost } = await import("../host-handover.js");
  await initializeAgent("alpha", "Review the fixture.");
  enrollHost(coordinator);
  const invitation = inviteHost();
  vi.stubEnv("ARCHIPELAGO_HOME", target);
  acceptHost(invitation);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  quiesceHost();
  const bundle = path.join(root, "transfer.enc");
  await exportHostBundle(bundle);
  vi.stubEnv("ARCHIPELAGO_HOME", target);
  const restored = path.join(root, "restored");
  await restoreHostBundle(bundle, restored);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  transferHost();
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  vi.stubEnv("ARCHIPELAGO_HOME", restored);
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  const { withHostReconnect } = await import("../host-authority.js");
  await withHostReconnect(async () => {
    expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  });
  const injected = path.join(restored, "agents", "rogue");
  fs.mkdirSync(injected);
  fs.writeFileSync(path.join(injected, "state.db"), "unexpected");
  expect(() => activateHost()).toThrow(/unexpected|changed/i);
  fs.rmSync(injected, { recursive: true });
  activateHost();
  expect(() => requireExecutionHost()).not.toThrow();
  expect(hostStatus().canDispatch).toBe(true);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  expect(() => transferHost()).toThrow();
});

it("refuses cutover during execution or when the coordinator is unreachable", async () => {
  const { source, target, coordinator } = fixture();
  const { withHostAuthority } = await import("../host-authority.js");
  const { quiesceHost } = await import("../host-handover.js");
  enrollHost(coordinator);
  const invitation = inviteHost();
  vi.stubEnv("ARCHIPELAGO_HOME", target);
  acceptHost(invitation);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  let release!: () => void;
  const active = withHostAuthority(() => new Promise<void>(resolve => { release = resolve; }));
  expect(() => quiesceHost()).toThrow(/active execution/i);
  release();
  await active;
  fs.renameSync(coordinator, coordinator + ".offline");
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  fs.renameSync(coordinator + ".offline", coordinator);
  expect(() => requireExecutionHost()).not.toThrow();
});

it("rejects tampered transfers and can roll back only through a new verified handover", async () => {
  const { source, target, coordinator } = fixture();
  const { initializeAgent } = await import("../local-config.js");
  const { quiesceHost, exportHostBundle, restoreHostBundle, transferHost, activateHost, cancelHandover } = await import("../host-handover.js");
  const { observePath, connectivityStatus, continueOnline } = await import("../state/connectivity.js");
  await initializeAgent("alpha", "Review the fixture.");
  observePath(false); observePath(true);
  const status = connectivityStatus();
  if (status.state !== "awaiting") throw new Error("Expected outage.");
  expect(continueOnline(status.outage, () => ({ checked: true }), () => true)).toBeTruthy();
  enrollHost(coordinator);
  const invitation = inviteHost();
  vi.stubEnv("ARCHIPELAGO_HOME", target);
  acceptHost(invitation);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  quiesceHost();
  const bundle = path.join(root, "transfer.enc");
  await exportHostBundle(bundle);
  const tampered = path.join(root, "tampered.enc");
  const bytes = fs.readFileSync(bundle); bytes[bytes.length - 1] ^= 1; fs.writeFileSync(tampered, bytes);
  vi.stubEnv("ARCHIPELAGO_HOME", target);
  await expect(restoreHostBundle(tampered, path.join(root, "bad"))).rejects.toThrow(/not current/i);
  const restored = path.join(root, "restored");
  await restoreHostBundle(bundle, restored);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  transferHost();
  expect(continueOnline(status.outage, () => ({}), () => true)).toBe(false);
  expect(() => cancelHandover()).toThrow();
  vi.stubEnv("ARCHIPELAGO_HOME", restored);
  activateHost();
  const back = inviteHost();
  const staging = path.join(root, "return-staging"); fs.mkdirSync(staging);
  vi.stubEnv("ARCHIPELAGO_HOME", staging);
  acceptHost(back);
  vi.stubEnv("ARCHIPELAGO_HOME", restored);
  quiesceHost();
  const returnBundle = path.join(root, "return.enc");
  await exportHostBundle(returnBundle);
  vi.stubEnv("ARCHIPELAGO_HOME", staging);
  const returned = path.join(root, "returned");
  await restoreHostBundle(returnBundle, returned);
  vi.stubEnv("ARCHIPELAGO_HOME", restored);
  transferHost();
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  vi.stubEnv("ARCHIPELAGO_HOME", returned);
  activateHost();
  expect(() => requireExecutionHost()).not.toThrow();
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
});

it("keeps a copied host identity fenced and leaves a cancelled handover paused", async () => {
  const { source, target, coordinator } = fixture();
  const { quiesceHost, cancelHandover } = await import("../host-handover.js");
  const { fleetPaused } = await import("../state/fleet-state.js");
  enrollHost(coordinator);
  const invitation = inviteHost();
  vi.stubEnv("ARCHIPELAGO_HOME", target);
  acceptHost(invitation);
  fs.copyFileSync(path.join(source, "execution-host.json"), path.join(target, "execution-host.json"));
  fs.chmodSync(path.join(target, "execution-host.json"), 0o600);
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  fs.rmSync(path.join(target, "execution-host.json"));
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  quiesceHost();
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  cancelHandover();
  expect(() => requireExecutionHost()).not.toThrow();
  expect(fleetPaused()).toBe(true);
});

it("refuses to export browser state without a verified migration", async () => {
  const { source, target, coordinator } = fixture();
  const { quiesceHost, exportHostBundle } = await import("../host-handover.js");
  enrollHost(coordinator);
  const invitation = inviteHost();
  vi.stubEnv("ARCHIPELAGO_HOME", target);
  acceptHost(invitation);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  fs.mkdirSync(path.join(source, "browser"));
  fs.writeFileSync(path.join(source, "browser", "records.db"), "unmigrated");
  quiesceHost();
  await expect(exportHostBundle(path.join(root, "transfer.enc"))).rejects.toThrow(/browser/i);
});


it("fences the normal orders CLI after quiescing", async () => {
  const { source, target, coordinator } = fixture();
  const { initializeAgent } = await import("../local-config.js");
  const { quiesceHost } = await import("../host-handover.js");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { fileURLToPath } = await import("node:url");
  await initializeAgent("alpha", "Review the fixture.");
  enrollHost(coordinator);
  const invitation = inviteHost();
  vi.stubEnv("ARCHIPELAGO_HOME", target);
  acceptHost(invitation);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  quiesceHost();
  const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
  await expect(promisify(execFile)(process.execPath, ["--import", "tsx", entry, "orders", "alpha", "tick"],
    { env: { ...process.env, ARCHIPELAGO_HOME: source } })).rejects.toMatchObject({ stderr: expect.stringMatching(/dispatch disabled/i) });
  expect(fs.existsSync(path.join(source, "agents", "alpha", "bank-orders.db"))).toBe(false);
});
