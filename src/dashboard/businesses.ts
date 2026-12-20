import { fork, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fleetDirectory } from "../fleet-paths.js";
import { getFleetOverview } from "./agent-service.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";

const key = (name: string) => createHash("sha256").update(name.toLowerCase()).digest("hex");
const parent = process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN;
const current = process.env.ARCHIPELAGO_BUSINESS_NAME || "Main business";
type Summary = Pick<Awaited<ReturnType<typeof getFleetOverview>>, "agents" | "finances">;

async function summary(name: string, origin: string, overview: Promise<Summary>) {
  try {
    const { agents, finances } = await overview;
    const chief = agents.find(a => a.id === "chief-of-staff");
    return { name, origin, chief: chief?.name ?? null, avatar: chief?.avatar, workers: agents.length - Number(!!chief),
      working: agents.filter(a => a.execution === "fresh").length,
      unconfirmed: agents.filter(a => a.execution === "unconfirmed").length,
      attention: agents.filter(a => a.attentionCount > 0).length,
      grossCents: finances.grossCents, partial: agents.some(a => a.state === "unavailable") };
  } catch { return { name, origin, partial: true }; }
}

// Each business owns a complete fleet. Keep the fixed Chief identity and all
// provider, approval and ledger state inside its own process and data directory.
export function businessRoutes(server: Server, entry: string): RouteHandler {
  const root = join(fleetDirectory(), "businesses");
  const children = new Map<string, { process: ChildProcess; ready: Promise<string> }>();
  function directory() {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    if (!lstatSync(root).isDirectory()) throw new Error("Invalid business directory");
  }
  function list() {
    if (!existsSync(root)) return [];
    directory();
    return readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && /^[a-f0-9]{64}$/.test(d.name)).map(d => {
      const name = readFileSync(join(root, d.name, "name"), "utf8");
      if (key(name) !== d.name) throw new Error("Invalid business");
      return name;
    });
  }
  function launch(name: string) {
    const id = key(name);
    const cached = children.get(id);
    if (cached) return cached.ready;
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Dashboard offline");
    const child = fork(fileURLToPath(entry), [], {
      execArgv: entry.endsWith(".ts") ? ["--import", "tsx"] : [],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
        ARCHIPELAGO_ALLOW_PAID: process.env.ARCHIPELAGO_ALLOW_PAID,
        ARCHIPELAGO_FIXTURE_URL: process.env.ARCHIPELAGO_FIXTURE_URL,
        ARCHIPELAGO_ONLINEPAY_LIVE: process.env.ARCHIPELAGO_ONLINEPAY_LIVE,
        ARCHIPELAGO_HOME: join(root, id), PORT: "0", ARCHIPELAGO_OPEN_BROWSER: "0",
        ARCHIPELAGO_BUSINESS_NAME: name, ARCHIPELAGO_PORTFOLIO_ORIGIN: "http://127.0.0.1:" + address.port }
    });
    const ready = new Promise<string>(resolve => {
      const timeout = setTimeout(() => { child.kill(); resolve(""); }, 15000);
      child.once("message", port => {
        clearTimeout(timeout);
        resolve(typeof port === "number" ? "http://127.0.0.1:" + port : "");
      });
      child.once("close", () => {
        clearTimeout(timeout);
        children.delete(id);
        resolve("");
      });
      child.on("error", () => resolve(""));
    });
    children.set(id, { process: child, ready });
    return ready;
  }
  if (!parent) {
    server.once("listening", () => {
      try { for (const name of list()) void launch(name); }
      catch { console.warn("Could not load all local businesses."); }
    });
    server.once("close", () => { for (const child of children.values()) child.process.kill(); });
  }
  return async ({ pathname, request, response, searchParams }) => {
    if (pathname !== "/api/businesses") return false;
    if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
    try {
      if (request.method === "GET") {
        // Only navigation metadata crosses the business boundary. Each dashboard
        // still reads its own agents, receipts and controls from its own server.
        if (parent) {
          try {
            const result = await fetch(parent + "/api/businesses?destinations=1", {
              redirect: "error", signal: AbortSignal.timeout(4000),
            });
            if (!result.ok) throw new Error("Directory unavailable");
            const { destinations } = await result.json();
            return sendJson(response, 200, { current, parent, destinations });
          } catch {
            return sendJson(response, 200, { current, parent, destinations: null });
          }
        }
        if (searchParams.has("destinations")) {
          const others = await Promise.all(list().map(async name => ({
            name, origin: (await children.get(key(name))?.ready) || undefined,
          })));
          return sendJson(response, 200, { destinations: [{ name: current, origin: "" }, ...others] });
        }
        const others = await Promise.all(list().map(async name => {
          const origin = await children.get(key(name))?.ready;
          if (!origin) return { name, partial: true };
          return summary(name, origin, fetch(origin + "/api/agents", { redirect: "error", signal: AbortSignal.timeout(3000) }).then(r => r.json()));
        }));
        return sendJson(response, 200, { current, businesses: [await summary(current, "", getFleetOverview()), ...others] });
      }
      if (parent || request.method !== "POST") return sendJson(response, 405, { error: "Use the portfolio to add a business." });
      const data = await readJsonBody(request, 512).catch(() => null);
      const name = data && typeof data === "object" && "name" in data && typeof data.name === "string"
        ? data.name.normalize("NFC").trim().replace(/\s+/g, " ") : "";
      if (!name || name.length > 60 || /[\x00-\x1f]/.test(name)) return sendJson(response, 400, { error: "Enter a business name of up to 60 characters." });
      directory();
      const dest = join(root, key(name));
      if (key(name) === key(current) || existsSync(dest)) return sendJson(response, 409, { error: "This business already exists." });
      const staging = mkdtempSync(join(root, ".new-"));
      writeFileSync(join(staging, "name"), name, { mode: 0o600 });
      renameSync(staging, dest);
      const origin = await launch(name);
      if (!origin) return sendJson(response, 503, { error: "Business saved. Restart the dashboard to retry setup." });
      return sendJson(response, 201, { name, origin });
    } catch { return sendJson(response, 503, { error: "The business directory is unavailable." }); }
  };
}
