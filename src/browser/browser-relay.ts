import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import type { BrowserControl, BrowserInput, BrowserView, BrowserViewScope } from "./agent-browser.js";

type Runtime = {
  read: (agentId: string) => BrowserView;
  attention: () => unknown;
  frame: (scope: BrowserViewScope) => Promise<Buffer | null>;
  control: (scope: BrowserViewScope, action: BrowserControl) => Promise<BrowserView>;
  input: (scope: BrowserViewScope, input: BrowserInput) => Promise<BrowserView>;
};
type Owner = { pid: number; token: string };
type Descriptor = Owner & { port: number; secret: string };
const lockPath = () => path.join(fleetDirectory(), "browser", "active.lock");
const readOwner = (): Owner => JSON.parse(fs.readFileSync(path.join(lockPath(), "owner.json"), "utf8"));
const descriptorPath = () => path.join(lockPath(), "viewer.json");

function sameSecret(actual: string | undefined, expected: string) {
  const a = Buffer.from(actual ?? "");
  const b = Buffer.from("Bearer " + expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// The listener exists only while this process owns the fleet browser lock.
export async function startBrowserRelay(scope: { agentId: string; jobId: string }, runtime: Runtime) {
  const owner = readOwner();
  if (owner.pid !== process.pid) throw new Error("Browser lock is not owned.");
  const secret = randomBytes(32).toString("hex");
  let lease: { client: string; timer?: NodeJS.Timeout } | undefined;
  const clear = () => { clearTimeout(lease?.timer); lease = undefined; };
  const revoke = async () => {
    clear();
    const view = runtime.read(scope.agentId);
    if (view.jobId !== scope.jobId || view.control !== "owner") return;
    const current = { ...scope, generation: view.generation };
    await runtime.control(current, "disconnect");
    if (view.teaching) await runtime.control(current, "teach-discard");
  };
  const renew = () => {
    if (!lease) return;
    clearTimeout(lease.timer);
    lease.timer = setTimeout(() => { void revoke().catch(() => {}); }, 12000);
    lease.timer.unref();
  };
  const server = createServer(async (request, response) => {
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify(value));
    };
    if (request.method !== "POST" || request.url !== "/viewer" || request.headers.origin ||
        !sameSecret(request.headers.authorization, secret)) return reply(403, {});
    try {
      let body = "";
      for await (const chunk of request) {
        body += String(chunk);
        if (Buffer.byteLength(body) > 8192) return reply(413, {});
      }
      const data = JSON.parse(body) as { op?: string; scope?: BrowserViewScope; client?: string; action?: BrowserControl | "heartbeat"; input?: BrowserInput; agentId?: string };
      const view = runtime.read(scope.agentId);
      if (data.op === "attention") return reply(200, runtime.attention());
      if (data.op === "view") return reply(200, data.agentId === scope.agentId ? view : null);
      const s = data.scope;
      if (!s || s.agentId !== scope.agentId || s.jobId !== scope.jobId ||
          view.jobId !== s.jobId || view.generation !== s.generation) return reply(409, {});
      if (data.op === "frame") return reply(200, (await runtime.frame(s))?.toString("base64") ?? null);
      if (typeof data.client !== "string" || !/^[0-9a-f-]{36}$/.test(data.client)) return reply(400, {});
      if (data.op === "control" && data.action === "takeover") {
        if (lease || view.control === "owner") return reply(409, {});
        lease = { client: data.client };
        renew();
        try { return reply(200, await runtime.control(s, "takeover")); }
        catch (error) { clear(); throw error; }
      }
      if (!lease || lease.client !== data.client || view.control !== "owner") return reply(409, {});
      renew();
      if (data.op === "control" && data.action === "heartbeat") return reply(200, view);
      if (data.op === "input" && data.input) return reply(200, await runtime.input(s, data.input));
      if (data.op === "control" && data.action &&
          ["handback", "disconnect", "teach-start", "teach-end", "teach-discard"].includes(data.action)) {
        const result = await runtime.control(s, data.action as BrowserControl);
        if (data.action === "handback" || data.action === "disconnect") clear();
        return reply(200, result);
      }
      return reply(400, {});
    } catch { return reply(409, {}); }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") { server.close(); throw new Error("Viewer relay unavailable."); }
  const descriptor: Descriptor = { ...owner, port: address.port, secret };
  try { fs.writeFileSync(descriptorPath(), JSON.stringify(descriptor), { mode: 0o600, flag: "wx" }); }
  catch (error) { server.close(); throw error; }
  return () => {
    clear();
    try {
      const saved = JSON.parse(fs.readFileSync(descriptorPath(), "utf8")) as Descriptor;
      if (saved.secret === secret) fs.unlinkSync(descriptorPath());
    } catch {}
    server.close();
    server.closeAllConnections();
  };
}

export async function requestBrowserRelay<T>(data: unknown): Promise<T> {
  const owner = readOwner();
  const file = fs.lstatSync(descriptorPath());
  if (!file.isFile() || (file.mode & 0o077) !== 0) throw new Error("Invalid viewer relay.");
  const descriptor = JSON.parse(fs.readFileSync(descriptorPath(), "utf8")) as Descriptor;
  if (descriptor.pid !== owner.pid || descriptor.token !== owner.token ||
      !Number.isInteger(descriptor.port) || descriptor.port < 1 || descriptor.port > 65535 ||
      !/^[0-9a-f]{64}$/.test(descriptor.secret)) throw new Error("Invalid viewer relay.");
  process.kill(owner.pid, 0);
  const response = await fetch("http://127.0.0.1:" + descriptor.port + "/viewer", {
    method: "POST", headers: { authorization: "Bearer " + descriptor.secret, "content-type": "application/json" },
    body: JSON.stringify(data), signal: AbortSignal.timeout(8000), redirect: "error",
  });
  if (!response.ok) throw new Error("Browser viewer unavailable.");
  return await response.json() as T;
}
