import { createHash, randomBytes } from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium, type BrowserContext } from "playwright";

const run = promisify(execFile);
const image = "archipelago-browser:1.58.2-r3";
const directory = join(dirname(fileURLToPath(import.meta.url)), "isolation");
const profileName = "archipelago-isolation";

function dockerBinary(): string {
  const binary = ["/opt/homebrew/bin/docker", "/usr/local/bin/docker", "/usr/bin/docker"].find(existsSync);
  if (!binary) throw new Error("Docker is unavailable. Run the isolated browser setup.");
  return binary;
}

function dockerArgs(): string[] {
  // Never use the user's active Docker context or an inherited daemon setting.
  const socket = join(homedir(), ".colima", profileName, "docker.sock");
  if (!existsSync(socket)) throw new Error("The dedicated Archipelago Colima profile is not running.");
  return ["--host", `unix://${socket}`];
}

function dockerEnvironment(): NodeJS.ProcessEnv {
  return { PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", HOME: homedir() };
}

async function docker(args: string[]): Promise<string> {
  const result = await run(dockerBinary(), [...dockerArgs(), ...args], {
    env: dockerEnvironment(), timeout: 60_000, maxBuffer: 1024 * 1024,
  });
  return result.stdout.trim();
}

export function browserIsolationMode(): "docker" | "local" {
  const mode = process.env.ARCHIPELAGO_BROWSER_ISOLATION ?? "docker";
  if (mode !== "docker" && mode !== "local") throw new Error("Invalid browser isolation mode.");
  return mode;
}

class EarlyBrowserExit extends Error {}

export function launchIsolatedBrowser(profile: string) {
  return startContainer(profile, true);
}

async function startContainer(profile: string, retryEarlyExit: boolean): Promise<{
  context: BrowserContext; close: () => Promise<void>;
}> {
  const volume = "archipelago-browser-" + createHash("sha256").update(resolve(profile)).digest("hex");
  const name = volume;
  const token = randomBytes(32).toString("hex");
  let server: Server | undefined;
  const relays = new Set<ChildProcess>();
  const sockets = new Set<Socket>();
  let context: BrowserContext | undefined;
  let containerId: string | undefined;
  const cleanup = async () => {
    for (const relay of relays) relay.kill();
    for (const socket of sockets) socket.destroy();
    server?.close();
    if (containerId) {
      const owned = containerId;
      containerId = undefined;
      await docker(["rm", "--force", owned]).catch(() => {});
    }
  };
  try {
    const info = JSON.parse(await docker(["image", "inspect", image])) as { Id: string; Config: { Labels: Record<string, string> } }[];
    if (!info[0]?.Id || info[0].Config.Labels?.["org.archipelago.browser.version"] !== "1.58.2") {
      throw new Error("The isolated browser image is missing or has an unexpected version.");
    }
    await docker(["volume", "create", "--label", "org.archipelago.browser=1", volume]);
    const volumes = JSON.parse(await docker(["volume", "inspect", volume])) as {
      Driver: string; Options: Record<string, string> | null; Labels: Record<string, string> | null;
    }[];
    if (volumes[0]?.Driver !== "local" || Object.keys(volumes[0].Options ?? {}).length ||
      volumes[0].Labels?.["org.archipelago.browser"] !== "1") throw new Error("Unexpected isolated browser volume.");
    // Use the inspected immutable image ID. There are no host bind mounts.
    containerId = await docker(["run", "--detach", "--rm", "--pull=never", "--name", name, "--hostname", "archipelago-browser",
      "--network=none", "--read-only", "--init", "--cap-drop=ALL",
      "--security-opt=no-new-privileges", `--security-opt=seccomp=${join(directory, "seccomp.json")}`,
      "--user=pwuser", "--pids-limit=256", "--memory=1g", "--cpus=2", "--shm-size=256m",
      "--tmpfs=/tmp:rw,nosuid,nodev,size=1g", "--env=HOME=/tmp/home",
      "--mount", `type=volume,source=${volume},target=/profile`, info[0].Id]);
    const inspect = JSON.parse(await docker(["inspect", containerId])) as {
      HostConfig: { NetworkMode: string; ReadonlyRootfs: boolean; Privileged: boolean };
      Mounts: { Type: string; Name: string; Destination: string }[];
    }[];
    const item = inspect[0];
    if (!item || item.HostConfig.NetworkMode !== "none" || !item.HostConfig.ReadonlyRootfs ||
      item.HostConfig.Privileged || item.Mounts.some(m => !(m.Type === "volume" && m.Name === volume && m.Destination === "/profile") &&
        !(m.Type === "tmpfs" && m.Destination === "/tmp")) ||
      item.Mounts.filter(m => m.Type === "volume").length !== 1) throw new Error("Unexpected isolated browser configuration.");

    const args = dockerArgs();
    server = createServer(socket => {
      sockets.add(socket);
      // Authenticate the first HTTP request before exposing the CDP stream.
      // The token never leaves this process or appears in Docker arguments.
      let pending = Buffer.alloc(0);
      const timeout = setTimeout(() => socket.destroy(), 3000);
      socket.once("close", () => { clearTimeout(timeout); sockets.delete(socket); });
      socket.on("error", () => socket.destroy());
      const authenticate = (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        if (pending.length > 16384) { socket.destroy(); return; }
        const end = pending.indexOf("\r\n\r\n");
        if (end < 0) return;
        socket.off("data", authenticate);
        clearTimeout(timeout);
        const prefix = `GET /${token}/`;
        if (!pending.subarray(0, prefix.length).equals(Buffer.from(prefix))) { socket.destroy(); return; }
        const first = Buffer.concat([Buffer.from("GET /"), pending.subarray(prefix.length)]);
        attachRelay(socket, first);
      };
      socket.on("data", authenticate);
    });
    function attachRelay(socket: Socket, first: Buffer) {
      const relay = spawn(dockerBinary(), [...args, "exec", "-i", containerId!, "node", "/opt/archipelago/relay.cjs"], {
        env: dockerEnvironment(), stdio: ["pipe", "pipe", "ignore"],
      });
      relays.add(relay);
      relay.stdin!.write(first);
      socket.pipe(relay.stdin!);
      relay.stdout!.pipe(socket);
      const stop = () => { socket.destroy(); relay.kill(); };
      socket.on("error", stop);
      socket.on("close", () => { sockets.delete(socket); relay.kill(); });
      relay.on("error", stop);
      relay.on("close", () => { relays.delete(relay); socket.destroy(); });
      relay.stdin!.on("error", stop);
    }
    await new Promise<void>((resolve, reject) => { server!.once("error", reject); server!.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Cannot open isolated browser relay.");
    // Discover the browser endpoint inside the container only after the
    // sandbox probe succeeds. The relay accepts a per-session secret prefix.
    const deadline = Date.now() + 45_000;
    let endpoint: string | undefined;
    while (!endpoint && Date.now() < deadline) {
      try {
        const value = await docker(["exec", containerId, "node", "-e",
          "if(!require('fs').existsSync('/tmp/ready'))process.exit(1);fetch('http://127.0.0.1:9222/json/version').then(r=>r.json()).then(j=>console.log(new URL(j.webSocketDebuggerUrl).pathname)).catch(()=>process.exit(1))"]);
        if (/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(value)) endpoint = value;
      } catch {
        const running = await docker(["inspect", "--format", "{{.State.Running}}", containerId]).catch(() => "false");
        if (running !== "true") throw new EarlyBrowserExit("Isolated Chromium exited before its sandbox check.");
      }
      if (!endpoint) await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!endpoint) throw new Error("Isolated Chromium failed to start with its sandbox enabled.");
    const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${address.port}/${token}${endpoint}`, { timeout: 5000 });
    context = browser.contexts()[0];
    if (!context) { await browser.close(); throw new Error("Missing isolated browser context."); }
    const owned = context;
    return { context: owned, close: async () => {
      try {
        // Closing a CDP client only disconnects it. Let Chromium flush its profile
        // and release the profile lock before retiring the container.
        if (containerId) await docker(["stop", "--time", "7", containerId]);
      } catch { /* The browser may already have crashed. */ }
      finally { await browser.close().catch(() => {}); await cleanup(); }
    } };
  } catch (error) {
    await cleanup();
    // No browser session or site request exists yet. Repeat every check in a fresh container.
    if (retryEarlyExit && error instanceof EarlyBrowserExit) {
      await new Promise(resolve => setTimeout(resolve, 500));
      return startContainer(profile, false);
    }
    throw new Error("Isolated browser unavailable. Check the dedicated Colima profile and run scripts/setup-isolated-browser.sh.", { cause: error });
  }
}
