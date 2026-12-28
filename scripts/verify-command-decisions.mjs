import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-funding-review-", allowPaid: "0" });
process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_DECISIONS = "1";
try {
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { recordFundingObservation } = await import("../src/conversations/command-decisions.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  const origin = await fixture.listen(createDashboardServer({
    allocationAuthority: { read: request => request.headers.cookie?.includes("fixture=owner") ? {
      localOwner: true, sessionValid: true, ownerRef: "local", sessionRef: "fixture", scope: { kind: "portfolio" },
      authorityRevision: "policy-1", limitCents: 0, enabled: false, activeExecutor: false,
      lockdownClear: true, validUntil: Date.now() + 60_000,
    } : undefined },
  }));
  async function api(path, body) {
    const response = await fetch(origin + "/api/" + path, {
      headers: { origin, "content-type": "application/json", cookie: "fixture=owner" },
      ...body && { method: "POST", body: JSON.stringify(body) },
    });
    assert.ok(response.ok, path + " " + response.status);
    return response.json();
  }
  const wallet = await api("pay-wallet");
  const chat = (await api("chief/commands", { requestId: crypto.randomUUID(), conversationId: null, text: "What are my operating funds?",
    scope: { kind: "portfolio" }, modelSelection: null }));
  const source = { operationId: chat.operationId, businessId: "studio", ownerRef: "local",
    beneficiaryId: "printer", commitmentId: "order-1", shortfallCents: 30000, termsRevision: "quote-1" };
  const observe = () => recordFundingObservation({ ...source, observedAt: Date.now(), sourceEventId: crypto.randomUUID() });
  const id = observe();
  assert.equal(observe(), id);
  const path = "/inbox?group=funding&review=" + id;
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  await fixture.launchBrowser(engine, { headless: true });
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  await context.addCookies([{ url: origin, name: "fixture", value: "owner" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const [route, theme, width] of [["/chief?chat=" + chat.conversationId, "light", 1280],
    ["/workspace", "dark", 1280], ["/inbox", "light", 390], ["/chief?new=1", "dark", 390]]) {
    await page.setViewportSize({ width, height: 860 });
    await page.goto(origin + route + (route.includes("?") ? "&" : "?") + "theme=" + theme);
    let surface = page.getByRole("main");
    if (route.includes("new=1")) {
      await page.getByRole("button", { name: /^Notifications/ }).first().click();
      surface = page.getByRole("dialog", { name: "Notifications" });
    }
    const link = surface.getByRole("link", { name: /Funding gap/i });
    await link.first().waitFor();
    assert.equal(await link.count(), 1, route);
    assert.equal(await link.getAttribute("href"), path);
    await link.press("Enter");
    await page.getByRole("button", { name: "Decline request" }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("review"), id);
    await page.reload();
    await page.getByRole("heading", { name: /Funding gap · A\$300/ }).waitFor();
    assert.equal(await page.getByRole("link", { name: /View conversation/ }).count(), 2);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  }
  await page.getByRole("button", { name: "Decline request" }).click();
  await page.getByText(/You declined this request/).waitFor();
  await page.reload();
  await page.getByText(/You declined this request/).waitFor();
  assert.equal((await api("inbox/funding")).items.length, 0);
  assert.deepEqual(await api("pay-wallet"), wallet);
  assert.deepEqual((await api("jobs")).jobs, []);
  // Exercise the integrated proposal writer too. It alone owns cancellation.
  await page.goto(origin + "/chief?new=1&theme=light");
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  await editor.fill("Allocate A$500 from my Owner wallet");
  await editor.press("Enter");
  await page.getByRole("button", { name: "Review A$500 allocation" }).click();
  await page.getByText("A$500 more is needed.", { exact: true }).waitFor();
  const proposalChat = new URL(page.url()).searchParams.get("chat");
  const [proposal] = (await api("chief/conversations/" + proposalChat)).messages.filter(row => row.command?.kind === "proposal");
  assert.ok(proposal?.command);
  for (let n = 0; n < 51; n++) {
    await api("chief/commands", { requestId: crypto.randomUUID(), conversationId: proposalChat,
      text: "What are my operating funds?", scope: { kind: "portfolio" }, modelSelection: null });
  }
  await page.goto(origin + "/inbox");
  const walletLink = page.getByRole("main").getByRole("link", { name: /Funding gap · A\$500/ });
  const walletPath = await walletLink.getAttribute("href");
  await walletLink.click();
  const reviewLink = page.getByRole("link", { name: "Review or cancel in Chief" });
  const position = new URLSearchParams({ chat: proposalChat, turn: proposal.id, operation: proposal.command.operationId });
  assert.equal(await reviewLink.getAttribute("href"), "/chief?" + position);
  await reviewLink.click();
  await page.getByText("A$500 more is needed.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByText("Allocation cancelled.", { exact: true }).waitFor();
  await page.goto(origin + walletPath);
  await page.getByText("You cancelled the original allocation proposal.").waitFor();
  assert.deepEqual(await api("pay-wallet"), wallet);
  assert.deepEqual((await api("jobs")).jobs, []);
  assert.deepEqual(errors, []);
  console.log("One funding review across Chief, Home, Inbox and Notifications. Reload, keyboard, decline, proposal cancellation and unchanged Pay/Jobs verified.");
} finally {
  await fixture.dispose();
}
