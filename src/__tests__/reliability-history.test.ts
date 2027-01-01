import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  observeIncident,
  observeJobFailure,
  pruneExpiredSyntheticArtifacts,
  prepareSyntheticReproduction,
  readReliabilityHistory,
} from "../state/reliability-history.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import Database from "better-sqlite3";
import { installedSourceIdentity } from "../state/reliability-history.js";

const digest = (value: string) => `sha256:${value.repeat(64).slice(0, 64)}`;
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-reliability-"));
  process.env.ARCHIPELAGO_HOME = home;
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  delete process.env.ARCHIPELAGO_HOME;
});

describe("Reliability history", () => {
  it("shows an empty first-use state without creating or mutating storage", () => {
    expect(readReliabilityHistory()).toEqual({ availability: "available", records: [] });
    expect(fs.existsSync(home)).toBe(true);
    expect(fs.readdirSync(home)).toEqual([]);
    expect(fs.existsSync(path.join(home, "reliability"))).toBe(false);
  });

  it("persists scoped observations and coalesces matching fingerprint and source digest", () => {
    const first = observeIncident({
      scope: "job-runtime",
      fingerprint: digest("a"),
      sourceDigest: digest("b"),
      buildIdentity: "mako@0.2.1",
      observedAt: 100,
    });
    const repeated = observeIncident({
      scope: "job-runtime",
      fingerprint: digest("a"),
      sourceDigest: digest("b"),
      buildIdentity: "mako@0.2.1",
      observedAt: 200,
    });
    expect(first.id).toBe(repeated.id);
    expect(repeated.observationCount).toBe(2);
    expect(repeated.lastConfirmedAt).toBe(200);
    expect(readReliabilityHistory()).toMatchObject({ availability: "available", records: [repeated] });
    expect(fs.readFileSync(path.join(home, "reliability", "history.db")).includes(Buffer.from("raw customer"))).toBe(false);
  });

  it("labels damaged history unavailable instead of returning an empty healthy result", () => {
    const directory = path.join(home, "reliability");
    fs.mkdirSync(directory, { mode: 0o700 });
    fs.writeFileSync(path.join(directory, "history.db"), "not a sqlite database", { mode: 0o600 });
    expect(readReliabilityHistory()).toEqual({ availability: "unavailable" });
  });

  it("records only a safe class from an existing failed Job transition", () => {
    const database = createDatabase(":memory:");
    try {
      const jobs = new JobStore(database.raw);
      const id = jobs.enqueue("synthetic prompt text");
      jobs.failBeforeStart(id, "synthetic private error detail");
    } finally { database.close(); }
    const result = readReliabilityHistory();
    expect(result.availability).toBe("available");
    if (result.availability !== "available") throw new Error("Expected saved incident evidence.");
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({ scope: "job-runtime", buildIdentity: "mako@0.2.1", observationCount: 1 });
    const databaseBytes = fs.readFileSync(path.join(home, "reliability", "history.db"));
    expect(databaseBytes.includes(Buffer.from("synthetic prompt text"))).toBe(false);
    expect(databaseBytes.includes(Buffer.from("synthetic private error detail"))).toBe(false);
  });

  it("computes identity from a standalone dist layout without source or lock files, and fails closed if absent", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mako-standalone-"));
    const stateDir = path.join(root, "dist", "state");
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.2.1" }));
    const moduleFile = path.join(stateDir, "reliability-history.js");
    fs.writeFileSync(moduleFile, "export {};\n");
    fs.writeFileSync(path.join(stateDir, "jobs.js"), "export {};\n");
    expect(installedSourceIdentity(root, moduleFile)).toMatchObject({ buildIdentity: "mako@0.2.1" });
    fs.rmSync(path.join(root, "package.json"));
    expect(installedSourceIdentity(root, moduleFile)).toBeUndefined();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.skipIf(!fs.existsSync(path.join(process.cwd(), "dist", "state", "jobs.js")))
    ("imports the built JobStore from an unpacked package without a lockfile", () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "mako-unpacked-package-"));
      try {
        fs.cpSync(path.join(process.cwd(), "dist"), path.join(root, "dist"), { recursive: true });
        fs.copyFileSync(path.join(process.cwd(), "package.json"), path.join(root, "package.json"));
        fs.symlinkSync(path.join(process.cwd(), "node_modules"), path.join(root, "node_modules"), "dir");
        const jobsUrl = pathToFileURL(path.join(root, "dist", "state", "jobs.js")).href;
        const databaseUrl = pathToFileURL(path.join(root, "dist", "state", "database.js")).href;
        const historyUrl = pathToFileURL(path.join(root, "dist", "state", "reliability-history.js")).href;
        const script = `
          const [{ JobStore }, { createDatabase }, { readReliabilityHistory }] = await Promise.all([
            import(${JSON.stringify(jobsUrl)}), import(${JSON.stringify(databaseUrl)}), import(${JSON.stringify(historyUrl)})
          ]);
          const database = createDatabase(":memory:");
          try {
            const jobs = new JobStore(database.raw);
            const id = jobs.enqueue("synthetic standalone package fixture");
            jobs.failBeforeStart(id, "synthetic standalone failure detail");
            const history = readReliabilityHistory();
            if (history.availability !== "available" || history.records.length !== 1 || history.records[0].buildIdentity !== "mako@0.2.1")
              throw new Error("Unpacked JobStore did not record a safe incident.");
            console.log(JSON.stringify({ availability: history.availability, count: history.records.length,
              buildIdentity: history.records[0].buildIdentity, lockfilePresent: false }));
          } finally { database.close(); }
        `;
        const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
          encoding: "utf8", timeout: 15_000,
          env: { ...process.env, ARCHIPELAGO_HOME: path.join(root, "owner-home") },
        });
        expect(fs.existsSync(path.join(root, "pnpm-lock.yaml"))).toBe(false);
        expect(JSON.parse(output)).toEqual({ availability: "available", count: 1, buildIdentity: "mako@0.2.1", lockfilePresent: false });
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });

  it("commits Job failure before best-effort Reliability storage can block on a lock", () => {
    const database = createDatabase(":memory:");
    observeIncident({ scope: "job-runtime", fingerprint: digest("9"), sourceDigest: digest("b"), buildIdentity: "mako@0.2.1" });
    const lock = new Database(path.join(home, "reliability", "history.db"));
    try {
      lock.exec("BEGIN EXCLUSIVE");
      const jobs = new JobStore(database.raw);
      const id = jobs.enqueue("synthetic prompt text");
      const startedAt = Date.now();
      jobs.failBeforeStart(id, "synthetic private error detail");
      expect(Date.now() - startedAt).toBeLessThan(1000);
      expect(jobs.get(id)?.state).toBe("failed");
    } finally {
      try { lock.exec("ROLLBACK"); } catch {}
      lock.close();
      database.close();
    }
  });

  it("commits interrupted Job failure before best-effort Reliability storage can block on a lock", () => {
    const database = createDatabase(":memory:");
    observeIncident({ scope: "job-runtime", fingerprint: digest("a"), sourceDigest: digest("b"), buildIdentity: "mako@0.2.1" });
    const lock = new Database(path.join(home, "reliability", "history.db"));
    try {
      const jobs = new JobStore(database.raw);
      const id = jobs.enqueue("synthetic interrupt fixture");
      const job = jobs.claim(Date.now(), Date.now() + 5_000);
      expect(job?.id).toBe(id);
      lock.exec("BEGIN EXCLUSIVE");
      const startedAt = Date.now();
      expect(jobs.interrupt(job!, { kind: "internal", description: "synthetic interrupt detail" }, "fail")).toBe("failed");
      expect(Date.now() - startedAt).toBeLessThan(1000);
      expect(jobs.get(id)?.state).toBe("failed");
    } finally {
      try { lock.exec("ROLLBACK"); } catch {}
      lock.close();
      database.close();
    }
  });

  it("holds unknown fixture fields and creates no reproduction artifact", () => {
    const incident = observeIncident({ scope: "job-runtime", fingerprint: digest("c"), sourceDigest: digest("b"), buildIdentity: "mako@0.2.1" });
    const result = prepareSyntheticReproduction({
      incidentId: incident.id,
      sourceDigest: digest("b"),
      evidence: { scope: "job-runtime", mystery: "synthetic unknown" },
      synthetic: true,
      now: 1000,
    });
    expect(result).toMatchObject({ status: "held", reason: "unclassified-field" });
    expect(result.artifact).toBeUndefined();
    expect(fs.readdirSync(path.join(home, "reliability"))).toEqual(["history.db"]);
    expect(readReliabilityHistory()).toMatchObject({ records: [{ reproductionStatus: "held", reproductionReason: "unclassified-field" }] });
  });

  it("removes classified sensitive fixture values before private artifact creation", () => {
    const incident = observeIncident({ scope: "job-runtime", fingerprint: digest("d"), sourceDigest: digest("b"), buildIdentity: "mako@0.2.1" });
    const result = prepareSyntheticReproduction({
      incidentId: incident.id,
      sourceDigest: digest("b"),
      evidence: {
        scope: "job-runtime",
        failureKind: "internal",
        customerContent: "synthetic customer text",
        prompt: "synthetic prompt",
        credential: "synthetic credential",
        account: "synthetic account",
        payment: "synthetic payment",
        secretPath: "/synthetic/private/path",
      },
      synthetic: true,
      now: Date.now(),
    });
    expect(result.status).toBe("created");
    if (result.status !== "created") throw new Error("Expected a sanitized fixture artifact.");
    expect(result.artifact).toMatchObject({ incidentId: incident.id, sourceDigest: digest("b"), label: "fixture" });
    expect(result.artifact.expiresAt).toBeLessThanOrEqual(result.artifact.createdAt + 7 * 24 * 60 * 60 * 1000);
    const file = path.join(home, result.artifact.path);
    expect(fs.statSync(file).mode & 0o077).toBe(0);
    const stored = fs.readFileSync(file, "utf8");
    for (const value of ["synthetic customer text", "synthetic prompt", "synthetic credential", "synthetic account", "synthetic payment", "/synthetic/private/path"])
      expect(stored).not.toContain(value);
    expect(stored).toContain('"scope":"job-runtime"');
    expect(readReliabilityHistory()).toMatchObject({ records: [{ reproductionStatus: "created", reproductionKind: "fixture",
      evidenceKind: "observed-incident", fixturePath: result.artifact.path }] });
  });

  it("does not reuse a fixture for unclassified evidence or a different failure kind", () => {
    const incident = observeIncident({ scope: "job-runtime", fingerprint: digest("6"), sourceDigest: digest("b"), buildIdentity: "mako@0.2.1" });
    const first = prepareSyntheticReproduction({ incidentId: incident.id, sourceDigest: digest("b"),
      evidence: { scope: "job-runtime", failureKind: "internal" }, synthetic: true, now: 5000 });
    expect(first.status).toBe("created");
    if (first.status !== "created") throw new Error("Expected the internal fixture.");
    const wrongScope = prepareSyntheticReproduction({ incidentId: incident.id, sourceDigest: digest("b"),
      evidence: { scope: "dashboard", failureKind: "internal" }, synthetic: true, now: 5000 });
    expect(wrongScope).toEqual({ status: "held", reason: "incident-scope-mismatch" });
    expect(readReliabilityHistory()).toMatchObject({ records: [{ reproductionStatus: "held", fixturePath: null,
      reproductionReason: "incident-scope-mismatch" }] });
    const unknown = prepareSyntheticReproduction({ incidentId: incident.id, sourceDigest: digest("b"),
      evidence: { scope: "job-runtime", failureKind: "internal", mystery: "synthetic unknown" }, synthetic: true, now: 6000 });
    const changedKind = prepareSyntheticReproduction({ incidentId: incident.id, sourceDigest: digest("b"),
      evidence: { scope: "job-runtime", failureKind: "timeout" }, synthetic: true, now: 7000 });
    expect(unknown).toEqual({ status: "held", reason: "unclassified-field" });
    expect(changedKind.status).toBe("created");
    if (changedKind.status !== "created") throw new Error("Expected the timeout fixture.");
    expect(changedKind.artifact.path).not.toBe(first.artifact.path);
    const firstStored = JSON.parse(fs.readFileSync(path.join(home, first.artifact.path), "utf8"));
    const changedStored = JSON.parse(fs.readFileSync(path.join(home, changedKind.artifact.path), "utf8"));
    expect(firstStored.evidence.failureKind).toBe("internal");
    expect(changedStored.evidence.failureKind).toBe("timeout");
    expect(fs.readdirSync(path.join(home, "reliability", "artifacts"))).toHaveLength(2);
  });

  it("holds artifact creation when the owner-private artifact directory is a symlink", () => {
    const incident = observeIncident({ scope: "job-runtime", fingerprint: digest("f"), sourceDigest: digest("b"), buildIdentity: "mako@0.2.1" });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "mako-artifact-target-"));
    const directory = path.join(home, "reliability", "artifacts");
    fs.symlinkSync(outside, directory, "dir");
    const result = prepareSyntheticReproduction({
      incidentId: incident.id,
      sourceDigest: digest("b"),
      evidence: { scope: "job-runtime", failureKind: "internal" },
      synthetic: true,
    });
    expect(result).toEqual({ status: "held", reason: "artifact-storage-unavailable" });
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(readReliabilityHistory()).toMatchObject({ records: [{ reproductionStatus: "held", reproductionReason: "artifact-storage-unavailable" }] });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("prunes expired artifacts on startup without erasing the incident history", () => {
    const incident = observeIncident({ scope: "job-runtime", fingerprint: digest("8"), sourceDigest: digest("b"), buildIdentity: "mako@0.2.1" });
    const result = prepareSyntheticReproduction({ incidentId: incident.id, sourceDigest: digest("b"),
      evidence: { scope: "job-runtime", failureKind: "internal" }, synthetic: true });
    expect(result.status).toBe("created");
    if (result.status !== "created") throw new Error("Expected a sanitized fixture artifact.");
    const artifact = path.join(home, result.artifact.path);
    expect(fs.existsSync(artifact)).toBe(true);
    expect(pruneExpiredSyntheticArtifacts(result.artifact.expiresAt)).toBe(1);
    expect(fs.existsSync(artifact)).toBe(false);
    expect(readReliabilityHistory()).toMatchObject({ records: [{ reproductionStatus: "created" }] });
  });

  it("does not mutate saved evidence when Reliability history is read", () => {
    observeIncident({ scope: "job-runtime", fingerprint: digest("e"), sourceDigest: digest("b"), buildIdentity: "mako@0.2.1" });
    const file = path.join(home, "reliability", "history.db");
    const before = fs.readFileSync(file);
    const modified = fs.statSync(file).mtimeMs;
    expect(readReliabilityHistory().availability).toBe("available");
    expect(readReliabilityHistory().availability).toBe("available");
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(fs.statSync(file).mtimeMs).toBe(modified);
  });

  it("surfaces missing identity without fabricating a build and recovers when identity becomes readable", () => {
    observeJobFailure("internal", "before-start", () => undefined);
    expect(readReliabilityHistory()).toMatchObject({ availability: "available", identityAvailability: "unavailable" });
    observeJobFailure("internal", "before-start", () => ({ sourceDigest: digest("a"), buildIdentity: "mako@0.2.1" }));
    expect(readReliabilityHistory()).toMatchObject({ availability: "available", records: [{ sourceDigest: digest("a"), evidenceKind: "observed-incident" }] });
    expect(readReliabilityHistory().records[0]).not.toHaveProperty("reproductionKind");
    expect(readReliabilityHistory()).not.toHaveProperty("identityAvailability");
  });
});
