import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, statSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createDashboardServer, dashboardLaunchUrl } from "../dashboard/server.js";
import { initializeAgent } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";

function doctor(port: string, home: string, node = process.execPath) {
  return spawnSync("/bin/sh", ["scripts/archipelago.sh", "doctor"], {
    encoding: "utf8",
    env: { ...process.env, ARCHIPELAGO_OPEN_BROWSER: "0", ARCHIPELAGO_NODE: node, ARCHIPELAGO_HOME: home, PORT: port },
  });
}

test("prints setup help before the app starts when Node is missing or the wrong version", () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "setup-launcher-test-"));
  try {
    const absent = path.join(temp, "absent");
    const old = path.join(temp, "old-node");
    writeFileSync(old, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo v20.0.0; exit 0; fi\nexit 1\n', { mode: 0o700 });
    const missing = doctor("4173", temp, absent);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("[node-missing]");
    const wrong = doctor("4173", temp, old);
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain("[node-version]");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test.skipIf(process.versions.node.split(".")[0] !== "22")("checks port and data folder with Node.js 22", async () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "setup-launcher-test-"));
  const server = createServer();
  try {
    expect(doctor("70000", temp).stderr).toContain("[port-invalid]");
    const file = path.join(temp, "file");
    writeFileSync(file, "");
    expect(doctor("4173", file).stderr).toContain("[storage]");
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener address");
    expect(doctor(String(address.port), temp).stderr).toContain("[port-busy]");
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(temp, { recursive: true, force: true });
  }
});

test("first native launch selects official consent once; settings and setup return locally", async () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "setup-launcher-consent-"));
  vi.stubEnv("ARCHIPELAGO_HOME", temp);
  vi.stubEnv("ARCHIPELAGO_OPEN_BROWSER", "1");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const marker = path.join(temp, "chatgpt-first-sign-in-attempt");
  const server = createDashboardServer();
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener address");
    const origin = `http://127.0.0.1:${address.port}`;
    expect(dashboardLaunchUrl(origin)).toBe(origin);
    expect(existsSync(marker)).toBe(false);
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    vi.stubEnv("ARCHIPELAGO_OPEN_BROWSER", "0");
    expect(dashboardLaunchUrl(origin)).toBe(origin);
    expect(existsSync(marker)).toBe(false);
    vi.stubEnv("ARCHIPELAGO_OPEN_BROWSER", "1");
    const authorization = new URL(dashboardLaunchUrl(origin));
    expect(authorization.origin).toBe("https://auth.openai.com");
    expect(authorization.pathname).toBe("/api/accounts/authorize");
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("redirect_uri")).toBe(`${origin}/auth/callback`);
    expect(statSync(marker).mode & 0o777).toBe(0o600);
    expect(dashboardLaunchUrl(origin)).toBe(origin);
    const decline = (url: URL) => fetch(`${origin}/auth/callback?${new URLSearchParams({
      state: url.searchParams.get("state")!, error: "access_denied",
    })}`, { redirect: "manual" });
    expect((await decline(authorization)).headers.get("location")).toBe(`${origin}/agents/new/chief-of-staff`);
    expect(dashboardLaunchUrl(origin)).toBe(origin);
    rmSync(marker);
    await initializeAgent("chief-of-staff", "Draft locally.");
    expect((await decline(new URL(dashboardLaunchUrl(origin)))).headers.get("location")).toBe(`${origin}/settings#connections`);
    const startSignIn = (returnPath: string) => fetch(`${origin}/api/chatgpt/sign-in`, { method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ returnPath }) });
    expect((await startSignIn("https://example.com/")).status).toBe(400);
    const manual = await startSignIn("/settings#connections");
    expect(manual.status).toBe(200);
    expect((await decline(new URL((await manual.json()).url))).headers.get("location")).toBe(`${origin}/settings#connections`);
    rmSync(marker);
    privateWrite("chatgpt-session.json", JSON.stringify({
      clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture",
      refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3_600_000, checkedAt: Date.now(),
      refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
    }));
    expect(dashboardLaunchUrl(origin)).toBe(origin);
    expect(existsSync(marker)).toBe(false);
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    vi.unstubAllEnvs();
    rmSync(temp, { recursive: true, force: true });
  }
});

test("doctor explains a missing isolated browser without starting a download", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "agent-browser-doctor-"));
  const server = createServer();
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.stubEnv("PLAYWRIGHT_BROWSERS_PATH", path.join(home, "empty"));
    const result = doctor(String(address.port), home);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Agent browser is not installed");
    expect(existsSync(path.join(home, "empty"))).toBe(false);
  } finally {
    if (server.listening) server.close();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

test("doctor reports the dedicated browser VM without starting it or installing local Chromium", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "browser-vm-doctor-"));
  try {
    vi.stubEnv("HOME", home);
    vi.stubEnv("ARCHIPELAGO_BROWSER_ISOLATION", "docker");
    vi.stubEnv("PLAYWRIGHT_BROWSERS_PATH", path.join(home, "empty"));
    const result = doctor("45981", home);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Isolated browser setup pending");
    expect(existsSync(path.join(home, ".colima"))).toBe(false);
    expect(existsSync(path.join(home, "empty"))).toBe(false);
  } finally { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); }
});
