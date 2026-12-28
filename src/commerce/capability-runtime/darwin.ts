import { execFile, spawn } from "node:child_process";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { nativeSource } from "./native.js";

export const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const tools = "/Library/Developer/CommandLineTools";

// Build the fixed trusted bootstrap from stdin in a private temporary directory.
// The application never passes guest code, environment or compiler options here.
let trusted: Promise<Buffer> | undefined;
async function compile(dir: string) {
  const path = join(dir, "reader");
  await new Promise<void>((resolve, reject) => {
    const compiler = execFile(tools + "/usr/bin/clang", [
      "-isysroot", tools + "/SDKs/MacOSX.sdk", "-Wno-deprecated-declarations",
      "-x", "c", "-", "-o", path, "-lz", "-lsandbox",
    ], { cwd: dir, env: { TMPDIR: dir }, timeout: 15000, killSignal: "SIGKILL", maxBuffer: 4096 },
    error => error ? reject(error) : resolve());
    compiler.stdin!.on("error", reject).end(nativeSource);
  });
  return readFileSync(path);
}

type Exit = { timedOut: boolean; code: number | null; signal: NodeJS.Signals | null; isolated: boolean; bytes: Buffer };
export async function runDarwin(home: string, allowed: () => boolean, payload: Buffer,
  matches: (artifactDigest: string) => boolean, beforeDispatch?: () => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "mako-offline-"));
  const locks: number[] = [];
  try {
    // Only the fixed interpreter is reusable. Each run gets a fresh executable,
    // process, sandbox and candidate, with no guest state on disk.
    trusted ??= compile(dir).catch(error => { trusted = undefined; throw error; });
    const binary = await trusted;
    const path = join(dir, "guest");
    writeFileSync(path, binary, { flag: "wx", mode: 0o700 });
    const artifactDigest = digest(binary);
    if (!matches(artifactDigest)) return "changed" as const;
    if (!allowed()) return;
    for (const slot of [0, 1]) {
      const fd = openSync(join(home, `novel-build-${slot}.lock`),
        constants.O_RDONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      locks.push(fd);
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 0) return;
    }
    const exit = await new Promise<Exit>((resolve, reject) => {
      const helper = spawn(path, [], { cwd: "/", env: {}, stdio: ["pipe", "pipe", "ignore", ...locks] });
      // The parent must not keep extra references to the same open file descriptions.
      while (locks.length) closeSync(locks.pop()!);
      let isolated = false, size = 0, failed = false, closed = false, timedOut = false;
      const chunks: Buffer[] = [];
      const stop = () => { if (!closed) { failed = true; helper.kill("SIGKILL"); } };
      const timeout = setTimeout(() => { timedOut = true; stop(); }, 5000);
      helper.on("error", () => { failed = true; });
      helper.stdin!.on("error", stop);
      helper.stdout!.on("error", stop).on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1048578) return stop();
        chunks.push(chunk);
        if (!isolated && size >= 2) {
          if (size !== 2 || !Buffer.concat(chunks).equals(Buffer.from("GO")) || !allowed()) return stop();
          isolated = true;
          void Promise.resolve().then(beforeDispatch).then(() => {
            if (closed || failed) return;
            if (!allowed()) return stop();
            helper.stdin!.end(payload);
          }).catch(stop);
        }
      });
      helper.on("close", (code, signal) => {
        closed = true;
        clearTimeout(timeout);
        if (failed && !isolated) return reject(Error("Isolation unavailable"));
        resolve({
          timedOut: timedOut || signal === "SIGALRM" || signal === "SIGXCPU",
          code: failed ? null : code, signal, isolated, bytes: Buffer.concat(chunks).subarray(2),
        });
      });
    });
    return { ...exit, artifactDigest };
  } finally {
    for (const fd of locks) closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}
