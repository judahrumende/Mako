import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function listenLoopback(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return `http://127.0.0.1:${server.address().port}`;
}

export async function closeLoopback(server) {
  await new Promise((resolve, reject) => {
    server.close(error => {
      if (error && error.code !== "ERR_SERVER_NOT_RUNNING") reject(error);
      else resolve();
    });
    server.closeAllConnections();
  });
}

// Standalone processes retain the fixture environment and fetch guard until exit:
// a dashboard's background work can outlive its HTTP listener.
export async function createBrowserFixture({ prefix, allowPaid, openRouterKeyProbe = false }) {
  const fleet = await mkdtemp(join(tmpdir(), prefix));
  process.once("exit", () => rmSync(fleet, { recursive: true, force: true }));
  const environment = {
    ARCHIPELAGO_HOME: fleet,
    ARCHIPELAGO_ALLOW_PAID: allowPaid,
    ARCHIPELAGO_FIXTURE_URL: undefined,
    ARCHIPELAGO_SECRETS_DIR: undefined,
  };
  const setEnvironment = ([key, value]) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  Object.entries(environment).forEach(setEnvironment);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (openRouterKeyProbe && url.href === "https://openrouter.ai/api/v1/key") {
      return Promise.resolve(Response.json({ data: { limit: 0.5, is_management_key: false } }));
    }
    assert.equal(url.hostname, "127.0.0.1");
    return originalFetch(input, { ...init, redirect: "error" });
  };

  const servers = [];
  let browser;
  async function listen(server) {
    servers.push(server);
    return listenLoopback(server);
  }

  return {
    fleet,
    listen,
    async startProvider(server) {
      process.env.ARCHIPELAGO_FIXTURE_URL = await listen(server);
    },
    async launchBrowser(launcher, options) {
      browser = await launcher.launch(options);
      return browser;
    },
    async newContext(origin, options) {
      const context = await browser.newContext(options);
      await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
      return context;
    },
    async dispose() {
      try {
        await browser?.close();
      } finally {
        try {
          await Promise.all(servers.reverse().map(closeLoopback));
        } finally {
          await rm(fleet, { recursive: true, force: true });
        }
      }
    },
  };
}

export function toolCall(name, args, id = crypto.randomUUID()) {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

export function sendChatCompletion(response, { id, model, usage, message }) {
  response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
    id,
    model,
    usage,
    choices: [{ finish_reason: message.tool_calls?.length ? "tool_calls" : "stop", message }],
  }));
}
