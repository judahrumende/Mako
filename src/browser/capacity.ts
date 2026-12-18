import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createServer } from "node:http";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fleetDirectory } from "../fleet-paths.js";

export function browserMemoryAvailable(): boolean {
  if (os.platform() === "darwin") {
    try {
      const pressure = Number(execFileSync("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], { timeout: 1000, encoding: "utf8" }).trim());
      const result = execFileSync("/usr/bin/memory_pressure", ["-Q"], { timeout: 1500, encoding: "utf8" });
      const available = Number(result.match(/free percentage:\s*(\d+)/i)?.[1]);
      return pressure <= 2 && available >= 15;
    } catch { return false; }
  }
  return os.freemem() / os.totalmem() >= 0.15;
}

export async function denyProxy(): Promise<{ address: string; close: () => void }> {
  const server = createServer((_request, response) => { response.writeHead(403); response.end(); });
  server.on("connect", (_request, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") { server.close(); throw new Error("Browser proxy unavailable."); }
  return { address: `http://127.0.0.1:${address.port}`, close: () => { server.close(); server.closeAllConnections(); } };
}

function removeStaleViewer(dir: string) {
  const viewer = path.join(dir, "viewer.json");
  const stat = fs.lstatSync(viewer, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o077)))
    throw new Error("Invalid browser viewer.");
  if (stat) fs.unlinkSync(viewer);
}

// Hold the browser's OS lock until the caller finishes inspecting or copying
// records. A crashed owner is cleared only after its profile is no longer used.
export function acquireIdleBrowser(root: string): () => void {
  const dir = path.join(root, "browser");
  const file = path.join(dir, "capacity.sqlite");
  try { const fd = fs.openSync(file, "wx", 0o600); fs.closeSync(fd); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o077))
    throw new Error("Browser is active or contains unsupported state.");
  const db = new Database(file, { timeout: 0, fileMustExist: true });
  try {
    try {
      db.exec("BEGIN EXCLUSIVE");
      const ownerFile = path.join(dir, "capacity-owner.json");
      if (fs.existsSync(ownerFile)) {
        const ownerStat = fs.lstatSync(ownerFile);
        if (!ownerStat.isFile() || ownerStat.nlink !== 1 || ownerStat.uid !== process.getuid?.() || (ownerStat.mode & 0o077))
          throw new Error("Invalid browser owner.");
        const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8")) as { profile?: unknown };
        if (typeof owner.profile !== "string" || !owner.profile) throw new Error("Invalid browser owner.");
        const processes = execFileSync("/bin/ps", ["-axo", "command="], { timeout: 1500, encoding: "utf8" });
        if (processes.includes(owner.profile)) throw new Error("Browser process is still active.");
        // A crashed worker can leave its relay and owner records behind.
        // Remove them only after acquiring the lock and checking the profile.
        removeStaleViewer(dir);
        fs.unlinkSync(ownerFile);
      }
    } catch { throw new Error("Browser is active or contains unsupported state."); }
    return () => { db.close(); };
  } catch (error) { db.close(); throw error; }
}

export function withIdleBrowser<T>(root: string, inspect: () => T): T {
  const release = acquireIdleBrowser(root);
  try { return inspect(); } finally { release(); }
}

// SQLite holds an OS-backed lock for the entire browser lifetime. Process
// termination releases it automatically. The durable profile record lets the
// next owner detect a browser process left behind by a crashed worker.
export function lockBrowser(profile: string): () => void {
  const dir = path.join(fleetDirectory(), "browser");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "capacity.sqlite");
  const fd = fs.openSync(file, "a", 0o600);
  fs.closeSync(fd);
  const db = new Database(file, { timeout: 0 });
  const ownerFile = path.join(dir, "capacity-owner.json");
  try {
    db.exec("BEGIN EXCLUSIVE");
    // A legacy owner can be reclaimed only when its process is gone and
    // its browser profile is no longer in use. An incomplete legacy record
    // remains fenced for operator inspection.
    const legacy = path.join(dir, "active.lock");
    if (fs.existsSync(legacy)) {
      const owner = JSON.parse(fs.readFileSync(path.join(legacy, "owner.json"), "utf8")) as { pid: number; profile: string };
      if (!Number.isSafeInteger(owner.pid) || owner.pid <= 1 || !owner.profile) throw new Error("Unknown legacy owner.");
      let dead = false;
      try { process.kill(owner.pid, 0); } catch (error) { dead = (error as NodeJS.ErrnoException).code === "ESRCH"; }
      const processes = execFileSync("/bin/ps", ["-axo", "command="], { timeout: 1500, encoding: "utf8" });
      if (!dead || processes.includes(owner.profile) || fs.existsSync(path.join(dir, "reclaim.lock")))
        throw new Error("Legacy browser owner.");
      fs.rmSync(legacy, { recursive: true });
    }
    if (fs.existsSync(ownerFile)) {
      const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8")) as { profile?: unknown };
      if (typeof owner.profile !== "string" || !owner.profile) throw new Error("Unknown browser owner.");
      const processes = execFileSync("/bin/ps", ["-axo", "command="], { timeout: 1500, encoding: "utf8" });
      if (processes.includes(owner.profile)) throw new Error("Browser process is still active.");
    }
    // A previous process can leave its relay descriptor behind. The exclusive
    // lock and profile check above establish that its browser is gone.
    if (fs.existsSync(ownerFile)) {
      removeStaleViewer(dir);
    }
    // The record is durable before the caller can launch a browser. Rename
    // avoids exposing a partial record after interruption.
    const temporary = ownerFile + "." + process.pid + ".tmp";
    const out = fs.openSync(temporary, "w", 0o600);
    try { fs.writeFileSync(out, JSON.stringify({ pid: process.pid, token: randomUUID(), profile })); fs.fsyncSync(out); }
    finally { fs.closeSync(out); }
    fs.renameSync(temporary, ownerFile);
  } catch {
    db.close();
    throw new Error("Browser capacity is reserved. Waiting for the active browser.");
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      const processes = execFileSync("/bin/ps", ["-axo", "command="], { timeout: 1500, encoding: "utf8" });
      if (!processes.includes(profile)) fs.rmSync(ownerFile, { force: true });
    } catch { /* Retain the profile record if shutdown cannot be confirmed. */ }
    finally { db.close(); }
  };
}
