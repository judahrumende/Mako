import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const fixture = await createBrowserFixture({ prefix: "sales-history-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { addSalesLead, qualifySalesLead, recordDemandEvidence, recordSalesReply, approvedSalesOrder, salesOfferTerms,
    defaultSalesDraft, claimSalesMail, finishSalesMail } =
    await import("../src/sales.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine);
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${origin}/work?view=sales`);
  await page.getByText(/No prospects yet/).waitFor();
  const [a, b] = ["alex", "sam"].map(name => {
    const { lead } = addSalesLead({ organization: "Fixture Co", sourceUrl: `https://${name}.example`, evidence: "Referral" });
    return qualifySalesLead(lead.id, `${name}@example.org`, "Requested an audit", { requestedAt: Date.now() }, "sales@example.org").id;
  });
  recordDemandEvidence({ action: "link-demand-organization", leadId: b, organizationId: a, evidence: "Registry", approved: true });
  const quote = defaultSalesDraft(b, "USD", "2027-01-15");
  claimSalesMail(quote.id, "sales@example.org", true);
  finishSalesMail(quote.id, { id: "sent-quote", threadId: "fixture-thread" });
  const thread = { account: "sales@example.org", threadId: "fixture-thread", mode: "all" };
  recordSalesReply(b, { id: "accepted", from: "sam@example.org", receivedAt: Date.now(), text: `I accept quote ${quote.id}` }, thread);
  const { acceptance } = approvedSalesOrder({ id: b, replyId: "accepted", approved: true, terms: salesOfferTerms("audit", null),
    sourceDigest: "fixture-source", inputFingerprint: "fixture-exports", priorFingerprints: new Map() });
  await page.goto(`${origin}/work?view=sales&lead=${a}`);
  const panel = page.locator(`[data-lead-id="${a}"]`);
  const toggle = panel.getByText("Organization history", { exact: true });
  await toggle.press("Enter");
  await panel.getByText("sam@example.org", { exact: true }).waitFor();
  await panel.getByText("Record opportunity", { exact: true }).press("Enter");
  await panel.getByLabel("Opportunity name").fill("February audit");
  await panel.getByLabel("Buyer requirement").fill("Review two exports");
  await panel.getByLabel("Next action", { exact: true }).fill("Check file formats");
  await panel.getByLabel("Action due").fill("2027-01-01");
  await panel.getByRole("button", { name: "Save opportunity" }).click();
  await panel.getByText(/Check file formats.*2027-01-01/).waitFor();
  assert.ok(await toggle.evaluate(node => node === document.activeElement), "Return focus to saved history");
  await panel.getByText("Record opportunity", { exact: true }).press("Enter");
  await panel.getByLabel("Create or update").selectOption({ index: 1 });
  await panel.getByLabel("Opportunity name").fill("March audit");
  const save = panel.getByRole("button", { name: "Save opportunity" });
  async function delaySave(submit = () => save.click()) {
    const submitted = page.waitForRequest(request => request.method() === "POST" && request.url() === `${origin}/api/sales`);
    const release = Promise.withResolvers();
    await page.route("**/api/sales", async route => {
      const response = await route.fetch();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await submit();
    await submitted;
    return async () => {
      release.resolve();
      await page.locator('#sales-status:text-is("Saved.")').waitFor();
    };
  }
  const finish = await delaySave();
  const other = page.locator(`[data-lead-id="${b}"]`);
  await other.locator(":scope > summary").press("Enter");
  await other.getByText("Organization history", { exact: true }).press("Enter");
  await other.getByText("Record opportunity", { exact: true }).press("Enter");
  const draft = other.getByLabel("Opportunity name");
  await draft.fill("Unfinished draft");
  await draft.press("ArrowLeft");
  const position = () => draft.evaluate(input => ({
    focus: document.activeElement === input, selection: input.selectionStart,
    scroll: [...document.querySelectorAll("*")].map(node => node.scrollTop).filter(Boolean),
  }));
  const before = await position();
  assert.ok(before.focus && before.scroll.length > 0);
  await finish();
  assert.equal(await draft.isVisible(), true, "Keep the other editor open");
  assert.equal(await draft.inputValue(), "Unfinished draft");
  assert.deepEqual(await position(), before);
  await panel.getByText("March audit", { exact: true }).waitFor();
  await panel.getByText(/Earlier update/).waitFor();
  await panel.getByLabel("Opportunity name").fill("April audit");
  const finishEdit = await delaySave();
  const loss = panel.getByLabel("Reason lost");
  await loss.fill("New unsaved reason");
  await loss.press(engine === webkit ? "Alt+Tab" : "Tab");
  assert.ok(await save.evaluate(node => node === document.activeElement));
  await finishEdit();
  assert.equal(await loss.inputValue(), "New unsaved reason");
  assert.ok(await loss.isVisible());
  await panel.getByText("April audit", { exact: true }).waitFor();
  await loss.fill("");
  await panel.getByLabel("Opportunity name").fill("May audit");
  const finishOrder = await delaySave();
  const heading = other.locator("summary", { hasText: /^Audit ·/ });
  await heading.press("Enter");
  const orderId = other.getByText(acceptance.orderId, { exact: true });
  await orderId.waitFor();
  await finishOrder();
  assert.ok(await heading.evaluate(node => node === document.activeElement), "Keep focus on the other order");
  assert.ok(await orderId.isVisible(), "Keep the other order open");
  await page.locator("#sales-reload").click();
  await page.locator('#sales-status:text-is("Saved.")').waitFor();
  assert.equal(await draft.isVisible(), true);
  assert.equal(await draft.inputValue(), "Unfinished draft");
  await page.reload();
  await toggle.press("Enter");
  await panel.getByText("May audit", { exact: true }).waitFor();
  for (const theme of ["light", "dark"]) {
    await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 600 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${theme} ${width}`);
    }
  }
  await page.route("**/api/sales?history=*", route => route.fulfill({ status: 503, json: { error: "Unavailable" } }));
  await toggle.press("Enter");
  await toggle.press("Enter");
  await panel.getByText(/History may be out of date/).waitFor();
  assert.equal(await panel.getByText("sam@example.org", { exact: true }).isVisible(), true);
  await page.unroute("**/api/sales?history=*");
  for (let i = 0; i < 99; i++) {
    const { lead } = addSalesLead({ organization: `Referral ${i}`, sourceUrl: `https://fixture${i}.example`, evidence: "Referral" });
    qualifySalesLead(lead.id, `referral${i}@example.org`, "Requested a quote", { requestedAt: Date.now() }, "sales@example.org");
  }
  await page.goto(`${origin}/work?view=sales`);
  await page.getByRole("button", { name: "Next prospects" }).click();
  await panel.locator(":scope > summary").press("Enter");
  await panel.getByText("Link same organization", { exact: true }).press("Enter");
  await panel.getByRole("button", { name: "Previous organizations" }).click();
  await panel.getByLabel("Existing organization").selectOption({ label: "Referral 98 · referral98@example.org" });
  await panel.getByLabel("Evidence these contacts belong to the same buyer").fill("Verified registry number");
  await panel.getByLabel("I verified the organization identity.").check();
  await panel.getByRole("button", { name: "Confirm organization identity" }).click();
  await page.locator('#sales-status:text-is("Saved.")').waitFor();
  await toggle.press("Enter");
  await panel.getByText("referral98@example.org", { exact: true }).waitFor();
  const db = new Database(join(fixture.fleet, "sales.db"));
  try {
    const oldDraft = defaultSalesDraft(a);
    db.prepare("UPDATE sales_messages SET body='Legacy quote' WHERE id=?").run(oldDraft.id);
    await page.goto(`${origin}/work?view=sales&lead=${a}`);
    const replace = panel.getByRole("button", { name: "Replace outdated draft" });
    await replace.press("Enter");
    const replacement = panel.getByText(/Terms revision/);
    await replacement.waitFor();
    assert.ok(await replacement.evaluate(node => node === document.activeElement), "Focus the replacement terms");
    assert.equal(await panel.getByText("Legacy quote").count(), 0);
    db.prepare("UPDATE sales_messages SET body='Legacy quote' WHERE leadId=? AND state='draft'").run(a);
    await page.reload();
    await toggle.press("Enter");
    await panel.getByText("Record opportunity", { exact: true }).press("Enter");
    const finishReplacement = await delaySave(() => replace.press("Enter"));
    assert.ok(await replace.isDisabled());
    const opportunity = panel.getByLabel("Opportunity name");
    await opportunity.fill("Next audit");
    await finishReplacement();
    await replacement.waitFor();
    assert.ok(await opportunity.evaluate(node => node === document.activeElement));
    assert.equal(await opportunity.inputValue(), "Next audit");
    db.prepare("UPDATE sales_orders SET agreementText=NULL WHERE orderId=?").run(acceptance.orderId);
    await page.goto(`${origin}/work?view=sales&lead=${b}`);
    const prepare = other.getByRole("button", { name: "Prepare updated terms" });
    const confirm = other.getByRole("button", { name: "Record renewed agreement" });
    for (const change of ["revision", "expiry", "current"]) {
      const posted = page.waitForResponse(r => r.request().method() === "POST" && r.url() === `${origin}/api/sales`);
      await prepare.press("Enter");
      const { id } = await (await posted).json();
      await other.getByText(new RegExp(`I accept quote ${id}`)).waitFor();
      claimSalesMail(id, "sales@example.org", true);
      finishSalesMail(id, { id: `sent-${change}`, threadId: "fixture-thread" });
      recordSalesReply(b, { id: change, from: "sam@example.org", receivedAt: Date.now(), text: `I accept quote ${id}` }, thread);
      if (change === "revision") db.prepare("UPDATE sales_messages SET body=body || ' Old policy.' WHERE id=?").run(id);
      if (change === "expiry") db.prepare("UPDATE sales_messages SET quoteExpiresAt=? WHERE id=?").run(Date.now(), id);
      await page.locator("#sales-reload").click();
      await other.getByText(`I accept quote ${id}`, { exact: true }).first().waitFor();
      if (change === "current") {
        await other.getByLabel("The buyer accepted these updated terms for this order.").check();
        await confirm.press("Enter");
        await other.getByText(/Renewed terms ·/).waitFor();
      } else {
        await prepare.waitFor();
        assert.equal(await confirm.count(), 0);
        const rejected = await page.request.post(`${origin}/api/sales`, {
          headers: { Origin: origin },
          data: { action: "renew-agreement", id: b, orderId: acceptance.orderId, replyId: change, approved: true },
        });
        assert.equal(rejected.status(), 400);
        assert.match(await rejected.text(), /current renewal quote/);
      }
    }
  } finally { db.close(); }
  assert.deepEqual(errors, []);
  console.log(engine.name(), "Sales history passed");
} finally {
  await fixture.dispose();
}
