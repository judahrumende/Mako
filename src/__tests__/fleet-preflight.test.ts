import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";

const run = promisify(execFile);
let root: string;

function snapshot(directory: string) {
  return fs.readdirSync(directory, { recursive: true }).sort().map(relative => {
    const file = path.join(directory, relative);
    const stat = fs.lstatSync(file);
    const digest = stat.isFile() ? createHash("sha256").update(fs.readFileSync(file)).digest("hex") : null;
    return [relative, stat.isDirectory(), stat.size, stat.mtimeMs, digest];
  });
}

function fixture() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mako-fleet-preflight-"));
  const source = path.join(root, "fleet");
  const backup = path.join(root, "backup");
  const agent = path.join(source, "agents", "alpha");
  fs.mkdirSync(agent, { recursive: true });
  fs.writeFileSync(path.join(agent, "agent.json"), JSON.stringify({ id: "alpha" }));
  const db = new Database(path.join(agent, "state.db"));
  db.exec("CREATE TABLE fixture (value TEXT); INSERT INTO fixture VALUES ('safe')");
  db.close();
  return { source, backup };
}

afterEach(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

it("verifies a restorable fleet backup without claiming handover authority or writing to the backup", async () => {
  const { source, backup } = fixture();
  const script = path.resolve("scripts/backup-restore.mjs");
  await run(process.execPath, [script, "backup-fleet", source, backup]);
  const before = snapshot(backup);
  const result = await run(process.execPath, [script, "preflight-fleet", backup]);
  expect(JSON.parse(result.stdout)).toEqual({
    restoreCandidate: "VALID",
    handover: "HOLD",
    blockers: [
      "Owner authorization is not recorded in the fleet backup.",
      "No remote executor fence can be verified from local backup data.",
      "External effects require source-side reconciliation before handover.",
      "The unsigned manifest establishes consistency, not backup provenance.",
    ],
  });
  expect(snapshot(backup)).toEqual(before);
});

it("holds an unsafe or tampered restore candidate", async () => {
  const { source, backup } = fixture();
  const script = path.resolve("scripts/backup-restore.mjs");
  await run(process.execPath, [script, "backup-fleet", source, backup]);
  fs.writeFileSync(path.join(backup, "agents", "alpha", "agent.json"), "tampered");
  await expect(run(process.execPath, [script, "preflight-fleet", backup]))
    .rejects.toMatchObject({ stderr: expect.stringMatching(/does not match its manifest/i) });
});

it("rejects an empty backup even when its manifest matches", async () => {
  const { backup } = fixture();
  fs.mkdirSync(backup);
  fs.writeFileSync(path.join(backup, "backup-manifest.json"), JSON.stringify({ version: 1, entries: [] }));
  const script = path.resolve("scripts/backup-restore.mjs");
  await expect(run(process.execPath, [script, "preflight-fleet", backup]))
    .rejects.toMatchObject({ stderr: expect.stringMatching(/no Archipelago fleet state/i) });
  const destination = path.join(root, "restored");
  await expect(run(process.execPath, [script, "restore-fleet", backup, destination]))
    .rejects.toMatchObject({ stderr: expect.stringMatching(/no Archipelago fleet state/i) });
  expect(fs.existsSync(destination)).toBe(false);
});

it("rejects a corrupt SQLite snapshot even when the manifest hash matches it", async () => {
  const { source, backup } = fixture();
  const script = path.resolve("scripts/backup-restore.mjs");
  await run(process.execPath, [script, "backup-fleet", source, backup]);
  const database = path.join(backup, "agents", "alpha", "state.db");
  fs.writeFileSync(database, "not a SQLite database");
  const manifestFile = path.join(backup, "backup-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as {
    entries: { path: string; sha256?: string }[];
  };
  const entry = manifest.entries.find(item => item.path === "agents/alpha/state.db");
  if (!entry) throw new Error("Missing fixture SQLite manifest entry.");
  entry.sha256 = createHash("sha256").update(fs.readFileSync(database)).digest("hex");
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  await expect(run(process.execPath, [script, "preflight-fleet", backup]))
    .rejects.toMatchObject({ stderr: expect.stringMatching(/integrity check|not a database/i) });
});

it("rejects manifest path traversal and leaves an outside sentinel unchanged", async () => {
  const { source, backup } = fixture();
  const script = path.resolve("scripts/backup-restore.mjs");
  await run(process.execPath, [script, "backup-fleet", source, backup]);
  const outside = path.join(root, "outside-sentinel");
  fs.writeFileSync(outside, "keep outside state unchanged");
  const manifestFile = path.join(backup, "backup-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as {
    entries: { path: string; sha256?: string }[];
  };
  manifest.entries[0].path = "../outside-sentinel";
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const before = snapshot(backup);
  await expect(run(process.execPath, [script, "preflight-fleet", backup]))
    .rejects.toMatchObject({ stderr: expect.stringMatching(/does not match its manifest/i) });
  expect(fs.readFileSync(outside, "utf8")).toBe("keep outside state unchanged");
  expect(snapshot(backup)).toEqual(before);
});

it("rejects symlinked backup entries without following them", async () => {
  const { source, backup } = fixture();
  const script = path.resolve("scripts/backup-restore.mjs");
  await run(process.execPath, [script, "backup-fleet", source, backup]);
  const outside = path.join(root, "outside-file");
  fs.writeFileSync(outside, "outside bytes");
  const skills = path.join(backup, "skills");
  fs.mkdirSync(skills);
  fs.symlinkSync(outside, path.join(skills, "linked-file"));
  const before = snapshot(backup);
  await expect(run(process.execPath, [script, "preflight-fleet", backup]))
    .rejects.toMatchObject({ stderr: expect.stringMatching(/expected a regular file/i) });
  expect(fs.readFileSync(outside, "utf8")).toBe("outside bytes");
  expect(snapshot(backup)).toEqual(before);
});

it("rejects a symlinked manifest", async () => {
  const { source, backup } = fixture();
  const script = path.resolve("scripts/backup-restore.mjs");
  await run(process.execPath, [script, "backup-fleet", source, backup]);
  const manifestFile = path.join(backup, "backup-manifest.json");
  const outside = path.join(root, "external-manifest.json");
  fs.renameSync(manifestFile, outside);
  fs.symlinkSync(outside, manifestFile);
  const before = snapshot(backup);
  await expect(run(process.execPath, [script, "preflight-fleet", backup]))
    .rejects.toMatchObject({ stderr: expect.stringMatching(/no regular manifest/i) });
  expect(snapshot(backup)).toEqual(before);
});
