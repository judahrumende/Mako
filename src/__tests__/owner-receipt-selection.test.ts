import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { ownerReceiptSelectionId } from "../dashboard/owner-receipt-selection.js";

const execFileAsync = promisify(execFile);

it("publishes one private durable selector key when two dashboard processes initialize together", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mako-owner-receipt-selector-"));
  const moduleUrl = new URL("../dashboard/owner-receipt-selection.ts", import.meta.url).href;
  const source = `import { ownerReceiptSelectionId } from ${JSON.stringify(moduleUrl)}; console.log(ownerReceiptSelectionId("chief-of-staff", "FIXTURE-REFERENCE"));`;
  try {
    const run = () => execFileAsync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", source], {
      cwd: process.cwd(),
      env: { ...process.env, ARCHIPELAGO_HOME: directory },
    });
    const [first, second] = await Promise.all([run(), run()]);
    expect(first.stdout.trim()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.stdout.trim()).toBe(first.stdout.trim());
    const key = fs.statSync(path.join(directory, "owner-receipt-selection.key"));
    expect(key.mode & 0o077).toBe(0);
    expect(key.nlink).toBe(1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

it("rotates expired URLs after key removal and fails closed on corrupt key state", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mako-owner-receipt-key-state-"));
  vi.stubEnv("ARCHIPELAGO_HOME", directory);
  try {
    const previous = ownerReceiptSelectionId("chief-of-staff", "FIXTURE-REFERENCE");
    fs.unlinkSync(path.join(directory, "owner-receipt-selection.key"));
    const current = ownerReceiptSelectionId("chief-of-staff", "FIXTURE-REFERENCE");
    expect(current).not.toBe(previous);
    fs.writeFileSync(path.join(directory, "owner-receipt-selection.key"), "corrupt", { mode: 0o600 });
    expect(() => ownerReceiptSelectionId("chief-of-staff", "FIXTURE-REFERENCE")).toThrow("Receipt selection key is unavailable.");
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
