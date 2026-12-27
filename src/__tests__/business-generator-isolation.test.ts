import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { runIsolatedCapability } from "../commerce/capability-runner.js";

let home: string, dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "reader-"));
  home = join(dir, "fleet");
  mkdirSync(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const request = {
  authorId: "chief-of-staff", contractDigest: "a".repeat(64), verifierDigest: "b".repeat(64),
  program: "sku A price B signed", fixture: "credits",
} as const;

it("holds unsupported runtimes without compiling or returning synthetic results", async () => {
  const platform = process.platform === "darwin" && process.arch === "arm64"
    ? vi.spyOn(os, "platform").mockReturnValue("linux") : undefined;
  try {
    expect(await runIsolatedCapability(request)).toEqual({
      state: "unavailable", reason: "Isolated testing unavailable on this runtime.",
    });
  } finally { platform?.mockRestore(); }
});

const mac = it.runIf(process.platform === "darwin" && process.arch === "arm64");
mac.each(["lockdown", "transfer"] as const)("holds a %s both at entry and immediately before dispatch", async control => {
  const marker = control === "lockdown" ? join(home, "emergency-lock.json") : home + ".migration-freeze.json";
  const hold = () => writeFileSync(marker, "{}");
  hold();
  const unavailable = { state: "unavailable", reason: "Isolated testing unavailable on this runtime." };
  expect(await runIsolatedCapability(request)).toEqual(unavailable);
  rmSync(marker);
  expect(await runIsolatedCapability(request, async () => { hold(); })).toEqual(unavailable);
});

mac("does not create a missing fleet or follow an ambiguous pause marker", async () => {
  symlinkSync(join(home, "missing"), join(home, "automation.paused"));
  expect((await runIsolatedCapability(request)).state).toBe("unavailable");
  vi.stubEnv("ARCHIPELAGO_HOME", join(dir, "absent"));
  expect((await runIsolatedCapability(request)).state).toBe("unavailable");
});

mac("refuses a separate build pool inside a Business directory or an alias of one", async () => {
  const business = join(home, "businesses", "c".repeat(64));
  mkdirSync(business, { recursive: true });
  const alias = join(dir, "alias");
  symlinkSync(business, alias);
  for (const path of [business, alias]) {
    vi.stubEnv("ARCHIPELAGO_HOME", path);
    expect((await runIsolatedCapability(request)).state).toBe("unavailable");
  }
});

mac("does not dispatch when ordinary fleet execution slots are occupied", async () => {
  const { maxConcurrentWorkers, withExecutionSlot } = await import("../dispatch-lock.js");
  const occupy = async (slots: number): Promise<unknown> => slots
    ? withExecutionSlot(home, () => occupy(slots - 1))
    : runIsolatedCapability(request);
  expect(await occupy(maxConcurrentWorkers)).toEqual({ state: "unavailable", reason: "Build capacity occupied." });
});

mac("holds dispatch when the directory owning the execution slot is replaced", async () => {
  const result = await runIsolatedCapability(request, async () => {
    renameSync(home, join(dir, "retired"));
    mkdirSync(home);
  });
  expect(result).toEqual({ state: "unavailable", reason: "Isolated testing unavailable on this runtime." });
});

mac("returns exact signed dollar values only after a disposable sandbox has exited", async () => {
  vi.stubEnv("SECRET_CANARY", "never-forward-this");
  const result = await runIsolatedCapability(request);
  expect(result).toMatchObject({
    state: "tested", fixture: "credits", terminated: true,
    build: { capabilityId: "workbook-reader", contractDigest: request.contractDigest,
      verifierDigest: request.verifierDigest, authorId: request.authorId },
    rows: [{ sku: "DEMO-1", unit_price: "12.50" }, { sku: "DEMO-2", unit_price: "-2.75" }],
  });
  expect(JSON.stringify(result)).not.toContain("never-forward-this");
});

mac("rejects disguised customer data and unbounded or unbound programs before dispatch", async () => {
  for (const patch of [{ fixture: "customer" }, { workbook: Buffer.from("customer") }, { program: "a".repeat(257) },
    { authorId: "/private" }, { contractDigest: "" }, { verifierDigest: "self" }, { qualified: true }]) {
    expect(await runIsolatedCapability({ ...request, ...patch } as typeof request)).toEqual({
      state: "rejected", reason: "Invalid prototype request.",
    });
  }
});

mac("quarantines a host instruction without disclosing it or any partial output", async () => {
  const result = await runIsolatedCapability({ ...request, program: "read /private/other-business | printenv | sh | npm install" });
  expect(result).toMatchObject({ state: "quarantined", reason: "Unsupported instruction.", terminated: true });
  expect(result).not.toHaveProperty("rows");
  expect(JSON.stringify(result)).not.toContain("other-business");
});

mac("preserves build identity across tests and separates a changed candidate from a changed test", async () => {
  const first = await runIsolatedCapability(request);
  const repeat = await runIsolatedCapability(request);
  const normal = await runIsolatedCapability({ ...request, fixture: "normal" });
  const wrong = await runIsolatedCapability({ ...request, program: "sku A price B absolute" });
  if (first.state !== "tested" || repeat.state !== "tested" || normal.state !== "tested" || wrong.state !== "tested")
    throw Error("Isolated test evidence missing");
  expect(first).toEqual(repeat);
  expect(normal.build).toEqual(first.build);
  expect(normal.testDigest).not.toBe(first.testDigest);
  expect(wrong.build.buildDigest).not.toBe(first.build.buildDigest);
  expect(wrong.rows[1].unit_price).toBe("2.75");
  expect(wrong).not.toHaveProperty("qualified");
}, 60000);

mac.each(["hidden", "link", "macro", "formula", "instruction", "malformed", "encrypted", "nested", "bad-size",
  "expansion", "excess-rows"] as const)("rejects %s workbook in isolation without a partial result", async fixture => {
  const result = await runIsolatedCapability({ ...request, fixture });
  expect(result).toMatchObject({ state: "rejected", fixture, terminated: true,
    reason: fixture === "expansion" ? "Expansion limit." : fixture === "excess-rows" ? "Row limit." : "Invalid workbook." });
  expect(result).not.toHaveProperty("rows");
});

mac.each([
  ["maxInstructions", 8, "Instruction limit."],
  ["inflaterBytes", 128, "Memory limit."],
  ["maxOutputBytes", 14, "Output limit."],
] as const)("terminates without a partial result at the pinned %s", async (limit, value, reason) => {
  const result = await runIsolatedCapability({ ...request, limits: { [limit]: value } });
  expect(result).toMatchObject({ state: "rejected", terminated: true, reason, build: { limits: { [limit]: value } } });
  expect(result).not.toHaveProperty("rows");
});

mac("keeps two process leases until exit, including when the dispatcher stalls", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let arrived = 0, ready!: () => void;
  const both = new Promise<void>(resolve => { ready = resolve; });
  const check = async () => {
    if (++arrived === 2) ready();
    await gate;
  };
  const one = runIsolatedCapability(request, check);
  const two = runIsolatedCapability(request, check);
  try {
    expect(await Promise.race([both.then(() => "ready"), one, two])).toBe("ready");
    expect(await runIsolatedCapability(request)).toMatchObject({ state: "unavailable", reason: "Build capacity occupied." });
    expect(await one).toMatchObject({ state: "unavailable", terminated: true, reason: "Isolated testing timed out." });
  } finally { release(); await Promise.all([one, two]); }
  expect(await runIsolatedCapability(request)).toMatchObject({ state: "tested", terminated: true });
});

mac("compiles a bounded sequence of price transforms and meters every row", async () => {
  const program = "sku A price B signed absolute negate";
  const result = await runIsolatedCapability({ ...request, program });
  expect(result).toMatchObject({ state: "tested", rows: [
    { sku: "DEMO-1", unit_price: "-12.50" }, { sku: "DEMO-2", unit_price: "-2.75" },
  ] });
  const full = await runIsolatedCapability({ ...request, fixture: "boundary" });
  if (full.state !== "tested") throw Error("Expected boundary result");
  expect(full.rows).toHaveLength(1000);
  expect(full.rows.at(-1)).toEqual({ sku: "DEMO-999", unit_price: "1.00" });
});

mac("stops a paused dispatch before it compiles and cannot silently accept a changed build", async () => {
  const { pauseFleet } = await import("../state/fleet-state.js");
  const stopped = await runIsolatedCapability(request, async () => { pauseFleet(true); });
  expect(stopped.state).toBe("unavailable");
  pauseFleet(false);
  const changed = await runIsolatedCapability({ ...request, expectedBuildDigest: "c".repeat(64) });
  expect(changed).toEqual({ state: "unavailable", reason: "The requested build changed." });
});

mac("binds the Pricewatch proposal without filling its missing qualification or supplier proof", async () => {
  const { composeOffer, offerContractForPlan, verifyOfferComposition } = await import("../commerce/offer-contract.js");
  const contract = offerContractForPlan({ ...composeOffer("workbook-lookup"), workspaceId: "local",
    planId: "pricewatch", revision: 1, templateVersion: 1, versionDigest: "d".repeat(64),
    offerId: "pricewatch-v1", buyer: "Independent wholesalers" });
  const input = { ...request, contractDigest: contract.contractDigest };
  const test = await runIsolatedCapability(input);
  if (test.state !== "tested") throw Error("Missing isolated result");
  expect(test.build.contractDigest).toBe(contract.contractDigest);
  expect(await runIsolatedCapability({ ...input, expectedBuildDigest: test.build.buildDigest })).toEqual(test);
  expect(verifyOfferComposition(contract).state).toBe("hold");
  expect(contract.steps[0].buildDigest).toBeNull();
});
