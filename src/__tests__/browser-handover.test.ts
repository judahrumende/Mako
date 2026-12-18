import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { lockBrowser } from "../browser/capacity.js";
import { openBrowserRecords } from "../browser/records.js";
import { inspectPrivateState, snapshotPrivateFile } from "../host-private-state.js";

let home: string;
function fixture() {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-handover-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  openBrowserRecords().close();
}
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

it("blocks handover during browser ownership and snapshots only records after release", async () => {
  fixture();
  const release = lockBrowser("handover-fixture");
  try {
    expect(() => inspectPrivateState(home)).toThrow(/Browser is active/);
    await expect(snapshotPrivateFile(home, "browser/records.db", path.join(home, "blocked.db"))).rejects.toThrow(/Browser is active/);
  }
  finally { release(); }
  expect(inspectPrivateState(home).files).toEqual(["browser/records.db"]);
  const destination = path.join(home, "snapshot", "records.db");
  await snapshotPrivateFile(home, "browser/records.db", destination);
  expect(fs.readdirSync(path.dirname(destination))).toEqual(["records.db"]);
  expect(fs.existsSync(path.join(home, "browser/capacity-owner.json"))).toBe(false);
});

it("recovers a stale viewer descriptor after a crashed owner", () => {
  fixture();
  execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import fs from "node:fs"; import path from "node:path"; import {lockBrowser} from "./src/browser/capacity.ts";
     lockBrowser("crashed-handover-fixture"); fs.writeFileSync(path.join(process.env.ARCHIPELAGO_HOME, "browser/viewer.json"), "{}", {mode: 0o600});`], { env: process.env });
  expect(inspectPrivateState(home).files).toEqual(["browser/records.db"]);
  const release = lockBrowser("new-handover-fixture");
  release();
  expect(fs.existsSync(path.join(home, "browser/viewer.json"))).toBe(false);
  expect(inspectPrivateState(home).files).toEqual(["browser/records.db"]);
});
