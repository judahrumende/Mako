import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-compound-", allowPaid: "0" });
for (const name of ["LOCAL", "COMPOUND", "REVIEWS", "PORTFOLIO", "FINANCE", "ALLOCATIONS"]) {
  process.env["ARCHIPELAGO_COMMAND_CENTRE_" + name] = "1";
}
const realNow = Date.now;
try {
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { withWorkerLock } = await import("../src/dispatch-lock.ts");
  const { seedDeclines, now, mixed } = await import("../src/__tests__/fixtures/command-compound.ts");
  Date.now = () => now;
  process.env.ARCHIPELAGO_FIXTURE_URL = "http://127.0.0.1:1";
  const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  const businesses = seedDeclines(directory);
  const ownerRef = crypto.randomUUID();
  const origin = await fixture.listen(createDashboardServer({
    reviewAuthority: {
      owner: () => ownerRef,
      canRead: (ref, id) => ref === ownerRef && businesses.includes(id),
      allows: (ref, id) => ref === ownerRef && businesses.includes(id),
    },
    allocationAuthority: { read: () => ({
      ownerRef, localOwner: true, sessionValid: true, sessionRef: "fixture", authorityRevision: "v1",
      enabled: true, activeExecutor: true, lockdownClear: true, scope: { kind: "portfolio" },
      limitCents: 100_000, validUntil: now + 86_400_000,
    }), withExecutor: run => run() },
  }));
  const read = async path => (await fetch(origin + "/api/" + path)).json();
  const pay = await read("pay-wallet");
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium, { headless: true });
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  const submit = async text => {
    await editor.fill(text);
    await editor.press("Enter");
  };
  const verified = await withWorkerLock(directory, async () => {
    await page.goto(origin + "/chief?new=1&theme=light");
    let admitted = 0;
    await page.route("**/api/chief/commands", async route => {
      const result = await route.fetch();
      assert.equal(result.status(), 200, await result.text());
      admitted++;
      await route.abort();
    }, { times: 1 });
    await submit(mixed);
    const jobs = page.getByRole("link", { name: /View Job for/ });
    await jobs.nth(1).waitFor();
    assert.equal(admitted, 1);
    await page.getByText(/Reconciled net profit/).first().waitFor();
    await page.getByRole("button", { name: /Review A\$500.*allocation/ }).first().waitFor();
    const chat = new URL(page.url()).searchParams.get("chat");
    assert.ok(chat);
    const history = async () => (await read("chief/conversations/" + chat)).messages;
    const [first] = await history();
    assert.deepEqual(first.command.children.map(c => c.state), ["completed", "waiting", "waiting", "needs_approval"]);
    await submit("Cancel those jobs");
    await page.getByText("Which action would you like to cancel?").waitFor();
    await page.goto(origin + "/chief?theme=dark&chat=" + chat);
    const both = page.getByRole("button", { name: "Both", exact: true });
    await both.waitFor();
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 840 });
      await both.scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await editor.fill("Keep my draft");
    const choice = page.getByRole("button", { name: "Harbour", exact: true });
    await choice.focus();
    await choice.press("Enter");
    await page.getByText(/Harbour · Review stopped/).first().waitFor();
    assert.equal(await editor.inputValue(), "Keep my draft");
    await page.reload();
    await page.getByText(/Harbour · Review stopped/).first().waitFor();
    assert.deepEqual((await history())[0].command.children.map(c => c.state), ["completed", "waiting", "stopped", "needs_approval"]);
    assert.equal((await read("jobs")).jobs.length, 2);
    assert.deepEqual(await read("pay-wallet"), pay);
    const position = new URLSearchParams({ chat, turn: first.id, operation: crypto.randomUUID() });
    await page.goto(origin + "/chief?" + position);
    await page.getByText(/This saved message is unavailable/).first().waitFor();
    assert.equal(await page.getByRole("region", { name: "Review budget allocation" }).count(), 0);
    assert.equal(await both.count(), 0);
    position.set("operation", first.command.children[3].operationId);
    await page.goto(origin + "/chief?" + position);
    await page.getByRole("button", { name: /Review A\$500.*allocation/ }).first().waitFor();
    assert.equal(await page.getByText(/This saved message is unavailable/).count(), 0);
    assert.deepEqual(await read("pay-wallet"), pay);
    assert.deepEqual(errors, []);
    return true;
  });
  assert.equal(verified, true);
  console.log("Chief recovered the original four outcomes, preserved the draft and stopped only Harbour.");
} finally {
  Date.now = realNow;
  await fixture.dispose();
}
