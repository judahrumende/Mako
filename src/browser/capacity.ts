import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createServer } from "node:http";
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

export function lockBrowser(profile: string): () => void {
  const dir = path.join(fleetDirectory(), "browser");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, "active.lock");
  const token = randomUUID();
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch {
    const reclaim = path.join(dir, "reclaim.lock");
    try {
      fs.mkdirSync(reclaim, { mode: 0o700 });
      try {
        const owner = JSON.parse(fs.readFileSync(path.join(lock, "owner.json"), "utf8")) as { pid: number; token: string; profile: string };
        if (!Number.isSafeInteger(owner.pid) || owner.pid <= 1 || !owner.profile) throw new Error("Unknown browser owner.");
        let dead = false;
        try { process.kill(owner.pid, 0); } catch (error) { dead = (error as NodeJS.ErrnoException).code === "ESRCH"; }
        const processes = execFileSync("/bin/ps", ["-axo", "command="], { timeout: 1500, encoding: "utf8" });
        if (!dead || processes.includes(owner.profile)) throw new Error("Browser owner is still active.");
        fs.rmSync(lock, { recursive: true });
        fs.mkdirSync(lock, { mode: 0o700 });
      } finally { fs.rmSync(reclaim, { recursive: true, force: true }); }
    } catch { throw new Error("Browser capacity is reserved. Waiting for the active browser."); }
  }
  fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ pid: process.pid, token, profile }), { mode: 0o600 });
  return () => {
    try {
      const owner = JSON.parse(fs.readFileSync(path.join(lock, "owner.json"), "utf8"));
      if (owner.pid === process.pid && owner.token === token) fs.rmSync(lock, { recursive: true });
    } catch {}
  };
}

