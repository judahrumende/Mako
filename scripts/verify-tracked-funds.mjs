import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-live-funds-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const origin = await fixture.listen(createDashboardServer());
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  await fixture.launchBrowser(engine, { headless: true });
  const context = await fixture.newContext(origin, { reducedMotion: "reduce", hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(9000);
  const visit = async (width, theme) => {
    await page.setViewportSize({ width, height: 600 });
    await page.goto(`${origin}/live`);
    await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
    await page.getByRole("heading", { name: "Live", exact: true }).waitFor();
  };
  for (const [width, theme] of [[1440, "dark"], [320, "light"]]) {
    await visit(width, theme);
    await page.getByRole("link", { name: "Set up an agent" }).waitFor();
  }
  const dir = await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Coordinate.", openRouterKey: "fixture" });
  createDatabase(stateFile(dir)).close();
  await visit(1440, "dark");
  await page.getByText("No financial history yet.").waitFor();
  const clock = Date.now;
  const now = clock();
  Date.now = () => now - 30 * 60_000;
  withFinance(finance => {
    for (const [seedCents, minutes] of [[10000, 30], [60000, 20]]) {
      Date.now = () => now - minutes * 60_000;
      finance.saveBudget({ seedCents, reserveCents: 1000, reinvestPercent: 50, minimumReturnPercent: 200 });
    }
    Date.now = () => now - 12 * 60_000;
    finance.confirm({ reference: "AP01", agent: "chief-of-staff", amountCents: 5000,
      statementId: "fixture", receivedAt: Date.now() - 60000 });
    Date.now = () => now - 5 * 60_000;
    finance.saveBudget({ seedCents: 58000, reserveCents: 1000, reinvestPercent: 50, minimumReturnPercent: 200 });
  });
  Date.now = clock;
  for (const theme of ["dark", "light"]) {
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.emulateMedia({ reducedMotion: width === 1440 ? "no-preference" : "reduce" });
      await visit(width, theme);
      await page.getByRole("img", { name: /Tracked funds/ }).waitFor();
      await page.getByRole("img", { name: /^AUD\s630.00$/ }).waitFor();
      await page.getByText(/Funds performance.*AUD\s50.00.*50%/).waitFor();
      await page.getByText(/opening funds.*AUD\s100.00/i).waitFor();
      const markers = page.getByRole("group", { name: "Financial events" });
      const preview = page.getByRole("region", { name: "Event details" });
      await markers.getByRole("button", { name: /Deposit.*500\.00/ }).hover();
      await preview.getByText(/Deposit.*500\.00/).waitFor();
      await markers.getByRole("button", { name: /Payment.*50\.00/ }).focus();
      await preview.getByText(/Payment.*50\.00/).waitFor();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await preview.getByText("AP01", { exact: true }).waitFor();
      await markers.getByRole("button", { name: /Withdrawal.*20\.00/ }).tap();
      await preview.getByText(/Withdrawal.*20\.00/).waitFor();
      if (process.env.EVIDENCE && [320, 1440].includes(width)) {
        await page.screenshot({ path: `${process.env.EVIDENCE}/${theme}-${width}.png`, fullPage: true });
      }
      await page.getByText("How funds are calculated").click();
      await page.getByText(/Profit unavailable/).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
  }
  const period = page.getByRole("group", { name: "Timeframe" });
  const metric = page.getByRole("group", { name: "Metric" });
  await period.getByRole("button", { name: "1D", pressed: true }).waitFor();
  await metric.getByRole("button", { name: "Tracked funds", pressed: true }).waitFor();
  const partial = page.getByRole("slider", { name: /Tracked funds.*1D/ });
  await partial.press("Home");
  await page.getByText(/:\d\d.*AUD\s100.00/).waitFor();
  await partial.press("Escape");
  await page.clock.setFixedTime(new Date("2024-03-31T12:00Z"));
  for (const [label, start] of Object.entries({
    LIVE: "2024-03-31T11:45Z", "1H": "2024-03-31T11:00Z", "1D": "2024-03-30T12:00Z",
    "1W": "2024-03-24T12:00Z", "1M": "2024-02-29T12:00Z", "3M": "2023-12-31T12:00Z",
    "1Y": "2023-03-31T12:00Z", ALL: "1970-01-01T00:00Z",
  })) {
    const read = page.waitForResponse(r => r.url().includes("/api/tracked-funds?") &&
      new URL(r.url()).searchParams.get("from") === String(Date.parse(start)));
    await period.getByRole("button", { name: label, exact: true }).click();
    assert.ok((await read).ok());
    await page.getByRole("img", { name: new RegExp(`Tracked funds.*${label}`) }).waitFor();
  }
  await metric.getByRole("button", { name: "Confirmed revenue" }).click();
  await page.getByRole("img", { name: /^AUD\s50.00$/ }).waitFor();
  await metric.getByRole("button", { name: "Profit" }).click();
  await page.getByText(/Profit unavailable.*not fully reconciled/).filter({ visible: true }).waitFor();
  await metric.getByRole("button", { name: "Tracked funds" }).click();
  await page.clock.setFixedTime(new Date(now));
  await period.getByRole("button", { name: "LIVE", exact: true }).click();
  const cursor = page.getByRole("slider", { name: /Tracked funds.*LIVE/ });
  await cursor.focus();
  await page.getByText(/:\d\d.*AUD\s630.00/).waitFor();
  await cursor.press("Home");
  await page.getByText(/:\d\d.*AUD\s600.00/).waitFor();
  await cursor.press("ArrowRight");
  await page.getByText(/:\d\d.*AUD\s650.00/).waitFor();
  const { width } = await cursor.boundingBox();
  await cursor.hover({ position: { x: width * .92, y: 80 } });
  await page.getByText(/:\d\d.*AUD\s630.00/).waitFor();
  await cursor.tap({ position: { x: width * .5, y: 80 } });
  await page.getByText(/:\d\d.*AUD\s650.00/).waitFor();
  await metric.getByRole("button", { name: "Confirmed revenue" }).click();
  await page.getByRole("img", { name: /^AUD\s50.00$/ }).waitFor();
  await page.clock.setFixedTime(new Date(now + 4 * 60_000));
  await page.getByRole("img", { name: /^AUD\s0.00$/ }).waitFor();
  await page.getByRole("img", { name: /Confirmed revenue.*low AUD\s0.00, high AUD\s0.00/ }).waitFor();
  await metric.getByRole("button", { name: "Tracked funds" }).click();
  await page.route("**/api/tracked-funds*", route => route.abort());
  await page.getByText(/Last confirmed/).waitFor();
  await page.getByRole("img", { name: /^AUD\s630.00$/ }).waitFor();
  await page.unroute("**/api/tracked-funds*");
  await page.getByText(/Last confirmed/).waitFor({ state: "hidden" });
  Date.now = () => now - 60 * 60_000;
  try {
    const worker = await createConfiguredAgent({ id: "studio", name: "Studio", instructions: "Review.", openRouterKey: "fixture" });
    createDatabase(stateFile(worker)).close();
  } finally {
    Date.now = clock;
  }
  await page.goto(`${origin}/live?business=studio`);
  await page.getByText(/Partial history. Opening funds unavailable/).waitFor();
  await metric.getByRole("button", { name: "Confirmed revenue" }).click();
  await page.getByRole("img", { name: /^AUD\s0.00$/ }).waitFor();
  assert.equal(await page.getByRole("group", { name: "Financial events" }).count(), 0);
  await page.clock.setFixedTime(new Date(clock()));
  await period.getByRole("button", { name: "1D", exact: true }).click();
  await metric.getByRole("button", { name: "Tracked funds" }).click();
  const { orderOperations } = await import("../src/order-operations.ts");
  const { saveRevenueTargets } = await import("../src/dashboard/revenue-goals.ts");
  saveRevenueTargets({ week: 10, month: 100, halfYear: 1000, year: 10000 });
  const agent = "chief-of-staff";
  withFinance(finance => {
    finance.saveBank({ name: "Fixture Business", bsb: "032001", accountNumber: "123456" });
    finance.propose({ id: "p1", agent, merchant: "Shop", reason: "Export licence", checkout: "https://example.com",
      amountCents: 1000, expectedRevenueCents: 5000 });
    finance.decide("p1", "approved");
  });
  const orders = orderOperations(agent);
  const order = await orders.issue({ id: "fixture-order", recipient: "buyer@example.net", optedIn: true,
    amountAud: "12.50", prompt: "Compare exports." });
  Date.now = () => now;
  const paid = await orders.settle(order.id, { statementId: "settled", receivedAt: now, amountCents: 1250 });
  withFinance(finance => {
    finance.decide("p1", "paid", 900);
    finance.reverse("AP01", agent, "Refund");
  });
  Date.now = clock;
  const markers = page.getByRole("group", { name: "Financial events" });
  const preview = page.getByRole("region", { name: "Event details" });
  for (const [width, theme] of [[1440, "dark"], [320, "light"]]) {
    await visit(width, theme);
    const goal = markers.getByRole("button", { name: /Revenue milestone.*10\.00/ });
    await goal.focus();
    await preview.getByText(/1 week target reached/).waitFor();
    await preview.getByRole("link", { name: "Revenue goal" }).click();
    await page.getByText(/1 week.*target/).first().waitFor();
    await visit(width, theme);
    await goal.waitFor();
    assert.equal(await markers.getByRole("button").count(), 7);
    await markers.getByRole("button", { name: /Paid expense.*9\.00/ }).tap();
    await preview.getByText(/Export licence/).waitFor();
    await preview.getByRole("link", { name: "Purchase" }).click();
    await page.getByRole("article").filter({ hasText: "Export licence" }).waitFor();
    await visit(width, theme);
    await markers.getByRole("button", { name: /Payment reversed/ }).focus();
    await preview.getByText(/Refund/).waitFor();
    assert.equal(await preview.getByRole("link", { name: "Open job" }).count(), 0);
    await markers.getByRole("button", { name: /Payment.*12\.50/ }).tap();
    assert.equal(await preview.getByRole("link", { name: "Open job" }).getAttribute("href"), `/jobs/${agent}/${paid.jobId}`);
    await preview.getByRole("link", { name: "Invoice" }).click();
    await page.getByText(`Invoice ${order.invoiceId}`, { exact: false }).first().waitFor();
  }
  await visit(390, "dark");
  await markers.getByRole("button", { name: /Payment.*12\.50/ }).press("Enter");
  const jobLink = preview.getByRole("link", { name: "Open job" });
  await jobLink.focus();
  withFinance(finance => finance.saveBudget({ seedCents: 59000, reserveCents: 1000, reinvestPercent: 50, minimumReturnPercent: 200 }));
  await markers.getByRole("button", { name: /Deposit.*10\.00/ }).waitFor();
  assert.ok(await jobLink.evaluate(node => document.activeElement === node));
  const milestone = markers.getByRole("button", { name: /Revenue milestone/ });
  await milestone.press("Enter");
  await orders.reverse(order.id, "Refund");
  await milestone.waitFor({ state: "hidden" });
  assert.ok(await markers.evaluate(group => group.contains(document.activeElement)));
  await visit(390, "dark");
  await markers.getByRole("button", { name: /Payment reversed.*12\.50/ }).focus();
  assert.equal(await markers.getByRole("button", { name: /Revenue milestone/ }).count(), 0);
  assert.equal(await preview.getByRole("link", { name: "Open job" }).count(), 1);
  await preview.getByRole("link", { name: "Open job" }).click();
  await page.waitForURL(`${origin}/jobs/${agent}/${paid.jobId}`);
  assert.deepEqual(errors, []);
  console.log(`${engine.name()} verified setup, coverage, all periods, inspection, rolling revenue, recovery, business scope, simultaneous markers, record links and reversals.`);
} finally {
  await fixture.dispose();
}
