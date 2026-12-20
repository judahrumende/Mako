import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";

it.each(["skip", "authorize"])("shares one Gmail authorization across the fleet (%s)", async setup => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-gmail-"));
  const home = path.join(directory, "fleet");
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const actualFetch = globalThis.fetch;
  const clientId = "fixture-google-client";
  const clientSecret = "fixture-google-secret";
  const accessToken = "fixture-gmail-access";
  const refreshToken = "fixture-gmail-refresh";
  const secrets = [clientId, clientSecret, accessToken, refreshToken];
  const scopes = ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"];
  const email = "shared@example.com";
  const requests: string[] = [];
  let authorization: URL | undefined;
  let consent = false;
  let expiresIn = 3600;
  let profileStatus = 200;
  let profileGate: Promise<void> | undefined;
  let refreshError: string | undefined;
  let grantedScopes = scopes;
  let mailbox = email;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    requests.push(`${init?.method ?? "GET"} ${url.href}`);
    if (url.href === "https://oauth2.googleapis.com/token") {
      const params = new URLSearchParams(String(init?.body));
      expect(params.get("client_id")).toBe(clientId);
      expect(params.get("client_secret")).toBe(clientSecret);
      if (params.get("grant_type") === "authorization_code") {
        expect(params.get("redirect_uri")).toBe(authorization?.searchParams.get("redirect_uri"));
        expect(createHash("sha256").update(params.get("code_verifier") ?? "").digest("base64url"))
          .toBe(authorization?.searchParams.get("code_challenge"));
      } else {
        expect(params.get("grant_type")).toBe("refresh_token");
        expect(params.get("refresh_token")).toBe(refreshToken);
        if (refreshError) return Response.json({ error: refreshError, error_description: clientSecret }, { status: 400 });
      }
      return Response.json({ access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn,
        token_type: "Bearer", scope: grantedScopes.join(" ") });
    }
    if (url.href === "https://gmail.googleapis.com/gmail/v1/users/me/profile") {
      expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${accessToken}`);
      await profileGate;
      return profileStatus === 200 ? Response.json({ emailAddress: mailbox })
        : new Response(clientSecret, { status: profileStatus });
    }
    throw new Error("Unexpected outbound service (setup cannot access or send messages).");
  });
  const server = createDashboardServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected local dashboard.");
    const origin = `http://127.0.0.1:${address.port}`;
    const status = async () => {
      const response = await actualFetch(`${origin}/api/connectors`);
      expect(response.ok).toBe(true);
      const text = await response.text();
      for (const secret of secrets) expect(text).not.toContain(secret);
      return JSON.parse(text).gmail;
    };
    const post = (route: string, body: unknown, source = origin) => actualFetch(origin + route, {
      method: "POST", headers: { Origin: source, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/v2/auth") return route.abort();
      authorization = url;
      expect(url.searchParams.get("scope")?.split(" ")).toEqual(scopes);
      expect(url.searchParams.get("access_type")).toBe("offline");
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      expect(url.searchParams.get("client_id")).toBe(clientId);
      expect(url.href).not.toContain(clientSecret);
      const callback = new URL(url.searchParams.get("redirect_uri") ?? "");
      expect(callback.origin).toBe(origin);
      callback.search = new URLSearchParams({ state: url.searchParams.get("state") ?? "",
        ...(consent ? { code: "fixture-code" } : { error: "access_denied", error_description: clientSecret }) }).toString();
      return route.fulfill({ status: 302, headers: { Location: callback.href } });
    });
    const enterClient = async () => {
      await page.getByLabel("Google OAuth client ID").fill(clientId);
      await page.getByLabel("Google OAuth client secret").fill(clientSecret);
    };
    const noBrowserSecrets = async () => {
      const data = await page.evaluate(() => JSON.stringify({ local: localStorage, session: sessionStorage, url: location.href }));
      for (const secret of secrets) expect(data).not.toContain(secret);
      expect(data).not.toContain("fixture-code");
    };
    expect(await status()).toMatchObject({ state: "disconnected", configured: false, grantedScopes: [] });
    expect((await post("/api/connectors", { action: "connect-gmail", destination: "sales", clientId, clientSecret }, "http://example.net")).status).toBe(403);
    expect((await post("/api/connectors", { action: "connect-gmail", destination: "https://example.net", clientId, clientSecret })).status).toBe(400);
    expect((await actualFetch(`${origin}/auth/gmail/callback?code=fixture-code&state=wrong`)).status).toBe(400);
    await page.goto(`${origin}/agents/new/chief-of-staff`);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("button", { name: "Continue with this amount" }).click();
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByLabel("OpenRouter API key").fill("fixture-model-key");
    await page.getByRole("button", { name: "Continue to shared tools" }).click();
    await page.getByRole("heading", { name: "Connect shared tools" }).waitFor();
    await enterClient();
    await noBrowserSecrets();
    if (setup === "skip") {
      await page.getByRole("button", { name: "Skip for now" }).click();
      expect(await page.getByLabel("Google OAuth client secret").inputValue()).toBe("");
      expect(requests).toHaveLength(0);
      expect(await status()).toMatchObject({ state: "disconnected" });
    } else {
      await page.getByRole("button", { name: "Connect Gmail", exact: true }).click();
      await page.getByText(/Gmail authorization was declined/).waitFor();
      await noBrowserSecrets();
      expect(await status()).toMatchObject({ state: "disconnected" });
      expect(requests).toHaveLength(0);
      consent = true;
      await enterClient();
      await page.getByRole("button", { name: "Connect Gmail", exact: true }).click();
      await page.getByText("Gmail authorization completed.", { exact: true }).waitFor();
      expect(new URL(page.url()).pathname).toBe("/agents/new/chief-of-staff");
      expect(await page.getByLabel("Google OAuth client secret").inputValue()).toBe("");
      await noBrowserSecrets();
      expect(await status()).toMatchObject({ state: "connected", email, grantedScopes: scopes });
      await page.getByRole("button", { name: "Review setup" }).click();
      await page.getByText("Gmail · Connected", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Edit key", exact: true }).click();
      expect(await page.getByLabel("OpenRouter API key").inputValue()).toBe("");
      await page.getByLabel("OpenRouter API key").fill("fixture-model-key");
      await page.getByRole("button", { name: "Save and return to review" }).click();
    }
    await page.getByRole("button", { name: "Create Chief of Staff" }).click();
    await page.getByRole("heading", { name: "What can I help with?", exact: true, level: 1 }).waitFor();
    await page.goto(`${origin}/agents?bot=chief-of-staff`);
    await page.getByRole("button", { name: "Open agent context" }).click();
    await page.getByRole("tab", { name: "Connectors" }).click();
    const shared = page.locator('[data-agents-key="gmail-connection"]');
    await shared.getByText(setup === "skip" ? "Disconnected" : "Connected", { exact: true }).waitFor();
    await shared.getByRole("link", { name: "Manage shared Gmail" }).click();
    if (setup === "skip") {
      consent = true;
      await enterClient();
      await page.getByRole("button", { name: "Connect Gmail", exact: true }).click();
      await page.getByText("Gmail authorization completed.", { exact: true }).waitFor();
    }
    const mail = page.locator("#gmail-connection");
    await mail.getByText("Connected", { exact: true }).waitFor();
    await mail.getByText(/gmail.readonly.*gmail.send/).waitFor();
    if (setup === "skip") {
      const saved = path.join(home, "sales-mail-session.json");
      const { check, ...legacy } = JSON.parse(fs.readFileSync(saved, "utf8"));
      expect(check.state).toBe("connected");
      fs.writeFileSync(saved, JSON.stringify(legacy));
      await page.reload();
      await mail.getByText("Unverified", { exact: true }).waitFor();
      expect(await status()).toMatchObject({ state: "unverified", email, grantedScopes: scopes });
      expect((await (await actualFetch(`${origin}/api/sales`)).json()).gmail).toEqual({ connected: true, email });
      await mail.getByRole("button", { name: "Check Gmail access" }).click();
      await mail.getByText("Connected", { exact: true }).waitFor();
      const delayedRefresh = async (duringRead: () => Promise<void>,
        trigger = () => page.getByRole("button", { name: "Refresh" }).click()) => {
        let releaseRead = () => {};
        let readReady = () => {};
        const captured = new Promise<void>(resolve => { readReady = resolve; });
        const holdRead = new Promise<void>(resolve => { releaseRead = resolve; });
        await page.route("**/api/sales?*", async route => {
          const response = await route.fetch();
          readReady();
          await holdRead;
          await route.fulfill({ response });
        }, { times: 1 });
        try {
          await trigger();
          await captured;
          await duringRead();
        } finally {
          releaseRead();
        }
        await page.locator("#sales-status").getByText("Saved.", { exact: true }).waitFor();
      };
      const braveKey = page.getByLabel("Brave Search API key");
      await page.getByText("Add a referral or known business", { exact: true }).click();
      await page.getByLabel("Organization name").fill("Fixture prospect");
      await page.getByLabel("Public source URL").fill("https://example.net/");
      await page.getByLabel("Reason this business may be relevant").fill("Fixture referral.");
      await delayedRefresh(async () => {
        await enterClient();
        await braveKey.fill("fixture-brave-draft");
        await braveKey.focus();
      }, () => page.getByRole("button", { name: "Add prospect" }).click());
      await page.locator("#sales-leads").getByText("Fixture prospect", { exact: true }).waitFor();
      expect(await braveKey.inputValue()).toBe("fixture-brave-draft");
      expect(await braveKey.evaluate(node => node === document.activeElement)).toBe(true);
      expect(await page.getByLabel("Google OAuth client ID").inputValue()).toBe(clientId);
      expect(await page.getByLabel("Google OAuth client secret").inputValue()).toBe(clientSecret);
      await noBrowserSecrets();
      let releaseProfile = () => {};
      profileGate = new Promise<void>(resolve => { releaseProfile = resolve; });
      profileStatus = 401;
      try {
        await mail.getByRole("button", { name: "Check Gmail access" }).click();
        await mail.getByText("Checking Gmail access…", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Refresh" }).click();
        await page.locator("#sales-status").getByText("Saved.", { exact: true }).waitFor();
        expect(await mail.getByRole("button", { name: "Check Gmail access" }).isDisabled()).toBe(true);
        await mail.getByText("Checking Gmail access…", { exact: true }).waitFor({ timeout: 3000 });
      } finally {
        releaseProfile();
      }
      profileGate = undefined;
      await mail.getByText("Expired", { exact: true }).waitFor();
      expect(await status()).toMatchObject({ state: "expired", email });
      expect(await page.getByLabel("Google OAuth client secret").inputValue()).toBe(clientSecret);
      profileStatus = 200;
      await mail.getByRole("button", { name: "Check Gmail access" }).click();
      await mail.getByText("Connected", { exact: true }).waitFor();
      await delayedRefresh(async () => {
        profileStatus = 401;
        await mail.getByRole("button", { name: "Check Gmail access" }).click();
        await mail.getByText("Expired", { exact: true }).waitFor();
      });
      await mail.getByText("Expired", { exact: true }).waitFor();
      expect(await status()).toMatchObject({ state: "expired", email });
      profileStatus = 200;
      await mail.getByRole("button", { name: "Check Gmail access" }).click();
      await mail.getByText("Connected", { exact: true }).waitFor();
    }
    const calls = requests.length;
    await page.reload();
    await mail.getByText("Connected", { exact: true }).waitFor();
    expect(requests).toHaveLength(calls);
    profileStatus = 503;
    await mail.getByRole("button", { name: "Check Gmail access" }).click();
    await mail.getByText("Unavailable", { exact: true }).waitFor();
    expect(await status()).toMatchObject({ state: "unavailable", configured: true, email });
    await page.reload();
    await mail.getByText("Unavailable", { exact: true }).waitFor();
    profileStatus = 401;
    await mail.getByRole("button", { name: "Check Gmail access" }).click();
    await mail.getByText("Expired", { exact: true }).waitFor();
    expect(await status()).toMatchObject({ state: "expired", configured: true, email });
    profileStatus = 200;
    grantedScopes = [scopes[1]];
    await mail.getByRole("button", { name: "Reconnect Gmail" }).click();
    await page.getByText(/Gmail authorization could not be completed/).waitFor();
    expect(await status()).toMatchObject({ state: "expired", email, grantedScopes: scopes });
    grantedScopes = scopes;
    mailbox = "other@example.net";
    await mail.getByRole("button", { name: "Reconnect Gmail" }).click();
    await page.getByText(/Gmail authorization could not be completed/).waitFor();
    expect(await status()).toMatchObject({ state: "expired", email });
    mailbox = email;
    expiresIn = 1;
    await mail.getByRole("button", { name: "Reconnect Gmail" }).click();
    await page.getByText("Gmail authorization completed.", { exact: true }).waitFor();
    await expect.poll(async () => (await status()).state, { timeout: 4000 }).toBe("expired");
    expiresIn = 3600;
    refreshError = "invalid_request";
    await mail.getByRole("button", { name: "Check Gmail access" }).click();
    await mail.getByText("Unavailable", { exact: true }).waitFor();
    expect(await status()).toMatchObject({ state: "unavailable", configured: true, email });
    refreshError = "invalid_grant";
    await mail.getByRole("button", { name: "Check Gmail access" }).click();
    await mail.getByText("Expired", { exact: true }).waitFor({ timeout: 3000 });
    expect(await status()).toMatchObject({ state: "expired", configured: true, email });
    expect(await mail.innerText()).not.toContain(clientSecret);
    refreshError = undefined;
    await mail.getByRole("button", { name: "Check Gmail access" }).click();
    await mail.getByText("Connected", { exact: true }).waitFor();
    expect(await status()).toMatchObject({ state: "connected", email, grantedScopes: scopes });
    await noBrowserSecrets();
    for (const id of ["worker-one", "worker-two"]) {
      expect((await post("/api/agents", { id, name: id, instructions: "Review work.", openRouterKey: "fixture-worker-key" })).status).toBe(201);
      const before = requests.length;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${origin}/agents?bot=${id}`);
      await page.getByRole("button", { name: "Open agent context" }).click();
      await page.getByRole("tab", { name: "Connectors" }).click();
      await shared.getByText("Connected", { exact: true }).waitFor();
      await shared.getByText(email, { exact: true }).waitFor();
      await shared.getByText(/gmail.readonly.*gmail.send/).waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      expect(requests).toHaveLength(before);
    }
    expect(requests.every(request => request === "POST https://oauth2.googleapis.com/token" ||
      request === "GET https://gmail.googleapis.com/gmail/v1/users/me/profile")).toBe(true);
    expect(fs.statSync(path.join(home, "sales-mail-session.json")).mode & 0o777).toBe(0o600);
    const backup = path.join(directory, "backup");
    execFileSync(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", home, backup]);
    expect(fs.existsSync(path.join(backup, "sales-mail-session.json"))).toBe(false);
    for (const entry of fs.readdirSync(backup, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())) {
      const bytes = fs.readFileSync(path.join(entry.parentPath, entry.name));
      for (const secret of secrets) expect(bytes.includes(secret)).toBe(false);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);
