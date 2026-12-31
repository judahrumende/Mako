import os from "node:os";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { withExecutionSlot } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { emergencyLockdownActive, fleetPaused } from "../state/fleet-state.js";
import { digest, runDarwin } from "./capability-runtime/darwin.js";
import { nativeSource } from "./capability-runtime/native.js";
import { fixtures, workbook, type WorkbookFixture } from "./capability-runtime/workbooks.js";

const ceilings = Object.freeze({
  maxRows: 1000, maxInputBytes: 262144, maxOutputBytes: 1048576, maxExpandedBytes: 1048576,
  maxEntries: 5, maxInstructions: 2000000, maxTimeMs: 5000, inflaterBytes: 65536,
});
type Limits = Record<keyof typeof ceilings, number>;
type Meter = "maxInstructions" | "inflaterBytes" | "maxOutputBytes";
export type CapabilityBuild = Readonly<{
  capabilityId: "workbook-reader"; authorId: string; buildDigest: string; contractDigest: string;
  verifierDigest: string; limits: Readonly<Limits>; artifactDigest: string; runtimeDigest: string; programDigest: string;
}>;
export type CapabilityRequest = {
  expectedBuildDigest?: string;
  limits?: Partial<Pick<Limits, Meter>>;
  authorId: string; contractDigest: string; verifierDigest: string; program: string; fixture: WorkbookFixture;
};
const unavailable = { state: "unavailable", reason: "Isolated testing unavailable on this runtime." } as const;
const busy = { state: "unavailable", reason: "Build capacity occupied." } as const;

// The shared pause check follows links. Only a definitely absent directory
// entry is clear here, including when a control is a dangling symlink.
function absent(path: string) {
  try { lstatSync(path); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
}

export async function runIsolatedCapability(input: CapabilityRequest, beforeDispatch?: () => Promise<void>) {
  try {
    if (os.platform() !== "darwin" || process.arch !== "arm64") return unavailable;
    const home = fleetDirectory();
    // Pin the existing fleet before the execution lock can create directories.
    // A system ancestor such as /tmp may be a link, the fleet itself may not.
    const original = lstatSync(home, { bigint: true });
    if (!original.isDirectory()) return unavailable;
    const root = realpathSync.native(home);
    if ([home, root].some(path => /\/businesses\/[a-f0-9]{64}(?:\/|$)/i.test(path))) return unavailable;
    const controls = [join(root, "automation.paused"), root + ".migration-freeze.json"];
    const allowed = () => {
      try {
        const current = lstatSync(home, { bigint: true });
        return fleetDirectory() === home && realpathSync.native(home) === root && current.isDirectory() &&
          current.dev === original.dev && current.ino === original.ino &&
          !fleetPaused() && !emergencyLockdownActive() && controls.every(absent);
      } catch { return false; }
    };
    if (!allowed()) return unavailable;
    const { program, fixture, authorId, contractDigest, verifierDigest, expectedBuildDigest } = input;
    const limits: Limits = { ...ceilings };
    const invalid = { state: "rejected", reason: "Invalid prototype request." } as const;
    if (input.limits !== undefined) {
      if (!input.limits || typeof input.limits !== "object" || Array.isArray(input.limits)) return invalid;
      for (const [key, value] of Object.entries(input.limits)) {
        if (!["maxInstructions", "inflaterBytes", "maxOutputBytes"].includes(key)
          || !Number.isSafeInteger(value) || value < 1 || value > ceilings[key as Meter]) return invalid;
        limits[key as Meter] = value;
      }
    }
    Object.freeze(limits);
    if (Object.keys(input).filter(k => k !== "limits" && k !== "expectedBuildDigest").sort().join(",") !== "authorId,contractDigest,fixture,program,verifierDigest"
        || typeof program !== "string" || !/^[ -~]{1,256}$/.test(program)
        || typeof authorId !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(authorId)
        || ![contractDigest, verifierDigest, ...(expectedBuildDigest === undefined ? [] : [expectedBuildDigest])].every(s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s))
        || !fixtures.includes(fixture)) return invalid;
    const source = Buffer.from(program);
    const bytes = workbook(fixture);
    if (bytes.length > limits.maxInputBytes) return invalid;
    const header = Buffer.alloc(20);
    header.writeUInt32LE(source.length);
    header.writeUInt32LE(bytes.length, 4);
    header.writeUInt32LE(limits.maxInstructions, 8);
    header.writeUInt32LE(limits.inflaterBytes, 12);
    header.writeUInt32LE(limits.maxOutputBytes, 16);
    const runtimeDigest = digest(JSON.stringify([nativeSource, os.version(), process.versions.node, process.versions.zlib]));
    const identify = (artifactDigest: string): CapabilityBuild => {
      const identity = { capabilityId: "workbook-reader" as const, contractDigest, verifierDigest, authorId,
        limits, artifactDigest, runtimeDigest, programDigest: digest(source) };
      return Object.freeze({ ...identity, buildDigest: digest(JSON.stringify(identity)) });
    };
    const matches = (artifact: string) => !expectedBuildDigest || identify(artifact).buildDigest === expectedBuildDigest;
    const result = await withExecutionSlot(root, async () => ({
      exit: await runDarwin(root, allowed, Buffer.concat([header, source, bytes]), matches, beforeDispatch),
    }));
    if (result?.exit === "changed") return { state: "unavailable", reason: "The requested build changed." } as const;
    if (!result || result.exit?.code === 11) return busy;
    const exit = result.exit;
    if (!exit?.isolated || !allowed()) return unavailable;
    const build = identify(exit.artifactDigest);
    const inputDigest = digest(bytes);
    const testDigest = digest(JSON.stringify([build.buildDigest, fixture, inputDigest]));
    const evidence = { build, fixture, inputDigest, testDigest, terminated: true as const };
    if (exit.timedOut) return { ...evidence, state: "unavailable", reason: "Isolated testing timed out." } as const;
    if (exit.code === 13) return { ...evidence, state: "quarantined", reason: "Unsupported instruction." } as const;
    const failures: Record<number, string> = { 12: "Invalid workbook.", 14: "Instruction limit.",
      15: "Memory limit.", 16: "Output limit.", 17: "Expansion limit.", 18: "Row limit." };
    if (exit.code && failures[exit.code])
      return { ...evidence, state: "rejected", reason: failures[exit.code] } as const;
    if (exit.code !== 0) return unavailable;
    const rows = [];
    const invalidOutput = { ...evidence, state: "quarantined", reason: "Invalid isolated output." } as const;
    if (!exit.bytes.length || exit.bytes.at(-1) !== 10) return invalidOutput;
    for (const line of exit.bytes.toString("latin1").slice(0, -1).split("\n")) {
      const match = /^([A-Z][A-Z0-9-]{0,31})\t(-?[0-9]{1,8}\.[0-9]{2})$/.exec(line);
      if (!match || rows.length >= limits.maxRows) return invalidOutput;
      rows.push({ sku: match[1], unit_price: match[2] });
    }
    if (Buffer.byteLength(JSON.stringify(rows)) > limits.maxOutputBytes)
      return { ...evidence, state: "rejected", reason: "Output limit." } as const;
    return { ...evidence, state: "tested" as const, rows, outputDigest: digest(JSON.stringify(rows)) };
  } catch { return unavailable; }
}

export type CapabilityOutcome = Awaited<ReturnType<typeof runIsolatedCapability>>;
