import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { agentMailRoutes } from "../dashboard/agent-mail-routes.js";

it("reports unconfigured Agent inboxes and rejects cross-origin connection changes", async () => {
  const home = mkdtempSync(join(tmpdir(), "mail-routes-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://" + request.headers.host);
    void agentMailRoutes({ request, response, pathname: url.pathname, searchParams: url.searchParams });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address(); if (!address || typeof address === "string") throw new Error();
    const base = "http://127.0.0.1:" + address.port;
    expect(await (await fetch(base + "/api/agent-mail")).json()).toEqual({ configured: false });
    const result = await fetch(base + "/api/agent-mail", { method: "POST", headers: {
      Origin: "https://untrusted.example", "Content-Type": "application/json",
    }, body: JSON.stringify({ endpoint: "https://mail.example.com", token: "fixture" }) });
    expect(result.status).toBe(403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true });
  }
});
