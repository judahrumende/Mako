import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { agentDirectory } from "../local-config.js";

let home: string;
let server: ReturnType<typeof createDashboardServer>;
let origin: string;

async function start() {
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local listener");
  origin = `http://127.0.0.1:${address.port}`;
}

async function stop() {
  await new Promise<void>(resolve => server.close(() => resolve()));
}

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mandate-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  await start();
});

afterEach(async () => {
  await stop();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const read = () => fetch(`${origin}/api/operating-mandate`);

it("lets the Owner review, cancel and confirm in Settings, then blocks stale edits", async () => {
  const browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 600 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    await page.goto(`${origin}/settings`);
    const panel = page.locator("#mandate");
    const edit = panel.getByRole("button", { name: "Edit mandate" });
    const review = panel.getByRole("button", { name: "Review terms" });
    const confirm = panel.getByRole("button", { name: "Confirm mandate" });
    await edit.press("Enter");
    for (const theme of ["Light", "Dark"]) {
      await page.getByLabel(theme, { exact: true }).check();
      for (const width of [1440, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 600 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      }
    }
    await panel.getByLabel("Protected reserve (AUD)").selectOption({ label: "0.00" });
    await panel.getByLabel("Research public opportunities").check();
    await review.click();
    expect(await panel.innerText()).toContain("Protected reserve (AUD): 0.00");
    await panel.getByRole("button", { name: "Cancel" }).click();
    expect((await (await read()).json()).current).toBeNull();
    await edit.click();
    await panel.getByLabel("Research public opportunities").check();
    await review.click();
    await confirm.press("Enter");
    await panel.getByText(/Effective revision 1/).waitFor();
    await page.reload();
    await panel.getByText(/Effective revision 1/).waitFor();
    expect(await panel.innerText()).toContain("Research public opportunities: Yes");
    await edit.click();
    await review.click();
    expect((await post({ ...first, expectedRevision: 1 })).status).toBe(200);
    await confirm.click();
    await panel.getByText(/mandate changed/).waitFor();
    await panel.getByRole("button", { name: "Reload mandate" }).click();
    await panel.getByText(/Effective revision 2/).waitFor();
    await edit.click();
    expect(await panel.getByLabel("Protected reserve (AUD)").inputValue()).toBe("0.00");
    await panel.getByRole("button", { name: "Cancel" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.route("**/api/operating-mandate", route => route.abort());
    await page.reload();
    await panel.getByText(/Could not verify the mandate/).waitFor();
    expect(await edit.count()).toBe(0);
  } finally {
    await browser.close();
  }
});

it("retains the confirmed ceiling when restoring a fleet backup", async () => {
  expect((await post(first)).status).toBe(200);
  const before = await (await read()).json();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mandate-backup-"));
  try {
    const backup = path.join(root, "backup");
    const restored = path.join(root, "restored");
    execFileSync(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", home, backup]);
    execFileSync(process.execPath, ["scripts/backup-restore.mjs", "restore-fleet", backup, restored]);
    vi.stubEnv("ARCHIPELAGO_HOME", restored);
    expect((await (await read()).json()).current).toEqual(before.current);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
const post = (input: unknown, source = origin) => fetch(`${origin}/api/operating-mandate`, {
  method: "POST", headers: { Origin: source, "Content-Type": "application/json" }, body: JSON.stringify(input),
});

const first = {
  confirm: true, expectedRevision: 0, policyVersion: 1,
  terms: {
    research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
    openAi: true, tavily: false, agentMail: false, inboundOnly: true,
    monthlyAudCents: 1000, monthlyUsdCents: 0, reserveAudCents: 0, growthPercent: 0,
  },
};

it("rejects unconfirmed, invalid and foreign requests and resolves a lost response only once", async () => {
  for (const input of [
    { ...first, confirm: false }, { ...first, policyVersion: 0 },
    { ...first, terms: { ...first.terms, monthlyUsdCents: -1 } },
    { ...first, terms: { ...first.terms, borrowing: true } },
    { ...first, terms: { ...first.terms, reserveAudCents: undefined } },
  ]) expect((await post(input)).status).toBe(400);
  expect((await post(first, "https://example.test")).status).toBe(403);
  expect((await (await read()).json()).current).toBeNull();
  const responses = await Promise.all([post(first), post(first)]);
  expect(responses.map(result => result.status)).toEqual([200, 200]);
  const other = { ...first, terms: { ...first.terms, research: false } };
  expect((await post(other)).status).toBe(409);
  expect(await (await read()).json()).toMatchObject({ current: { revision: 1, terms: first.terms }, previous: [] });
});

it("returns the exact confirmed terms, including zeros, and prior decisions after restart", async () => {
  expect((await post(first)).status).toBe(200);
  const saved = await (await read()).json();
  expect(saved.current).toMatchObject({ revision: 1, policyVersion: 1, confirmedAt: expect.any(Number) });
  expect(saved.current.terms).toEqual(first.terms);
  const second = { ...first, expectedRevision: 1, terms: { ...first.terms, monthlyAudCents: 0, reserveAudCents: 1000 } };
  expect((await post(second)).status).toBe(200);
  await stop();
  await start();
  const restored = await (await read()).json();
  expect(restored.current.revision).toBe(2);
  expect(restored.current.terms).toEqual(second.terms);
  expect(restored.previous).toEqual([saved.current]);
});

it("keeps an existing Chief's approvals without adopting a mandate on upgrade", async () => {
  const dir = agentDirectory("chief-of-staff");
  fs.mkdirSync(dir, { recursive: true });
  const profile = JSON.stringify({
    name: "Chief of Staff", instructions: "", keyEnv: "ARCHIPELAGO_KEY_CHIEF",
    lifetimeLimitNanos: 0, dailyLimitNanos: 0, maxTurns: 1,
  });
  fs.writeFileSync(path.join(dir, "agent.json"), profile);
  const result = await read();
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ current: null, previous: [] });
  expect(fs.readFileSync(path.join(dir, "agent.json"), "utf8")).toBe(profile);
});
