// Disposable browser proof for the private experiment summary and detail on the
// Businesses page (#623). Uses a throwaway ARCHIPELAGO_HOME, no provider calls,
// and intercepts the experiment read route to exercise populated, empty, failed
// and unverified states. Only disposable records are saved.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createBrowserFixture } from "./verification-fixture.mjs";

const root = resolve(".");
const playwright = process.env.PLAYWRIGHT_MODULE ?? "playwright";
const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? "webkit" : "chromium";
const { [engine]: launcher } = await import(isAbsolute(playwright) ? pathToFileURL(playwright) : playwright);
const out = await mkdtemp(join(tmpdir(), "mako-private-experiments-ui-"));
console.log(`Evidence: ${out}`);

const browserFixture = await createBrowserFixture({ prefix: "mako-private-experiments-ui-", allowPaid: "1", openRouterKeyProbe: true });
const scope = { workspaceId: "main", businessId: "business-a" };
const base = {
  workspaceId: "main", businessId: "business-a", requestId: "req-1", exclusions: ["No customer contact", "No provider spend"],
  successMeasure: "Three qualified buyer replies", stopCondition: "Stop after fourteen days without a reply", costCeilingMinor: 5000,
  currency: "AUD", expiresAt: Date.now() + 10 * 86_400_000, revision: 2, createdAt: 1, updatedAt: 2,
  permissionState: "not-granted", decision: "private", nextPermittedStep: "Owner review of the plan",
};
const experiments = [
  { ...base, experimentId: "exp-observed", hypothesis: "Sell a checklist to dental clinics",
    remainingMs: 9 * 86_400_000, evidenceLevel: "observed", actualCostMinor: 1200, reservedCostMinor: 800,
    evidenceRefs: [{ kind: "rehearsal", id: "rh-1", revision: 1, workspaceId: "main", businessId: "business-a" }],
    rehearsal: { rehearsalId: "rh-1", experimentId: "exp-observed", revision: 1, requestId: "r", status: "held", reason: "Waiting for owner approval.",
      evidenceLevel: "observed", availability: "unavailable", elapsedMs: null, costMinor: null, currency: "AUD", createdAt: 1,
      candidateRef: {}, dependenciesRef: {}, contractRef: {}, fixtureRef: {}, expectedAnswersRef: {}, runtimeRef: null } },
  { ...base, experimentId: "exp-unknown", hypothesis: "Rent a niche directory listing", remainingMs: 0, currency: "JPY", reservedCostMinor: 800,
    evidenceLevel: null, actualCostMinor: null, exclusions: [], evidenceRefs: [], rehearsal: null },
];
// Home needs one fleet read to leave the empty-fleet setup layout; the private experiment
// reads themselves are fixtures. No external actions are permitted.
const fleetAgent = { id: "chief-of-staff", name: "Chief of Staff", state: "idle", avatar: "penguin" };
const listed = { availability: "available", experiments };

const errors = [];
try {
  let signedIn = false;
  const origin = await browserFixture.listen(
    (await import(pathToFileURL(join(root, "src/dashboard/server.ts")))).createDashboardServer({
      privateExperimentBusiness: { ...scope, businessReference: "fixture-business" },
      allocationAuthority: { read: () => signedIn ? {
        ownerRef: "owner", sessionRef: "session", authorityRevision: "revision-1", localOwner: true,
        sessionValid: true, lockdownClear: true, activeExecutor: true, enabled: true, limitCents: 0,
        validUntil: Date.now() + 60_000, scope: { kind: "portfolio" },
      } : undefined },
      reviewAuthority: { owner: () => signedIn ? "owner" : undefined,
        canRead: (_, id) => signedIn && id === scope.businessId,
        allows: (_, id) => signedIn && id === scope.businessId },
    }));
  const browser = await browserFixture.launchBrowser(launcher, { channel: process.env.PLAYWRIGHT_CHANNEL, headless: true });
  async function openBusiness(page) {
    // Enter from a same-origin document. Direct address-bar visits have no trusted referrer.
    await page.goto(origin + "/settings");
    await Promise.all([
      page.waitForURL(origin + "/workspace?business=1"),
      page.evaluate(() => { location.assign("/workspace?business=1"); }),
    ]);
  }
  const themes = ["light", "dark"];
  const viewports = { desktop: { width: 1440, height: 900 }, narrow: { width: 320, height: 720 } };

  // 1. Unverified real server: no scope on the page, so the panel says so and never requests records.
  {
    const context = await browserFixture.newContext(origin, { viewport: viewports.desktop, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.stack ?? error.message));
    const requests = [];
    page.on("request", request => { if (request.url().includes("/api/private-experiments")) requests.push(request.url()); });
    await page.route("**/api/agents", route => route.request().method() === "GET"
      ? route.fulfill({ json: { agents: [fleetAgent] } }) : route.continue());
    await openBusiness(page);
    await page.getByRole("heading", { level: 2, name: "Private experiments" }).waitFor();
    await page.getByText("Private experiments need a verified Business scope", { exact: false }).waitFor();
    assert.equal(requests.length, 0, "unverified page must not request experiment records");
    await page.screenshot({ path: join(out, "unverified-desktop.png"), fullPage: false });
    console.log("Unverified state verified: no scope, no experiment request.");
    await context.close();
  }

  // Use the server-rendered scope, real experiment API and disposable store.
  signedIn = true;
  {
    const context = await browserFixture.newContext(origin, { viewport: viewports.desktop, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => errors.push(error.stack ?? error.message));
    await page.route("**/api/agents", route => route.fulfill({ json: { agents: [fleetAgent] } }));
    const saved = await fetch(origin + "/api/private-experiments", {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ ...scope, requestId: "actual-plan", hypothesis: "Classify synthetic rows.",
        exclusions: ["No network"], successMeasure: "All rows match.", stopCondition: "Stop on mismatch.",
        costCeilingMinor: 0, currency: "AUD", expiresAt: Date.now() + 86_400_000 }),
    });
    assert.equal(saved.status, 201);
    await openBusiness(page);
    await page.getByRole("button", { name: "View plan: Classify synthetic rows." }).click();
    const panel = page.locator("#private-experiments");
    await panel.getByText("All rows match.").waitFor();
    signedIn = false;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await panel.getByText("Private experiment records are unavailable for this Business.").waitFor();
    assert.equal(await panel.getByText("All rows match.").count(), 0);
    await context.close();
    signedIn = true;
    console.log("Server-rendered scope, saved plan and session revocation verified.");
  }

  for (const theme of themes) {
    for (const [name, viewport] of Object.entries(viewports)) {
      const context = await browserFixture.newContext(origin, { viewport, reducedMotion: "reduce" });
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.stack ?? error.message));
      page.setDefaultTimeout(7500);
      await context.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
      await page.route("**/api/agents", route => route.request().method() === "GET"
        ? route.fulfill({ json: { agents: [fleetAgent] } }) : route.continue());
      await page.route("**/api/private-experiments?**", route => route.fulfill({ json: listed }));
      await openBusiness(page);
      const section = page.locator("#private-experiments");
      await section.getByRole("heading", { level: 2, name: "Private experiments" }).waitFor();
      assert.equal(await section.locator(".private-experiment-item").count(), 2, `${theme}/${name}: two summaries`);
      await section.getByText("Evidence unavailable", { exact: false }).first().waitFor();
      await section.getByText("Actual unavailable", { exact: false }).first().waitFor();
      await section.getByText("Expired", { exact: false }).first().waitFor();

      await section.getByText(/Reserved JPY\s*800/).first().waitFor();
      // Enter on the first focused plan button opens its detail.
      const firstOpen = section.getByRole("button", { name: "View plan: Sell a checklist to dental clinics" });
      await firstOpen.focus();
      assert.equal(await firstOpen.evaluate(node => node.matches(":focus-visible")), true, `${theme}/${name}: keyboard focus is visible`);
      await page.keyboard.press("Enter");
      const detail = section.locator(".private-experiment-detail");
      await detail.getByRole("heading", { level: 3, name: "Sell a checklist to dental clinics" }).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H3", `${theme}/${name}: focus moves to detail`);
      assert.equal(await firstOpen.getAttribute("aria-expanded"), "true");
      await detail.getByText("Waiting for owner approval.", { exact: false }).waitFor();
      await detail.getByText("Not granted").waitFor();
      await detail.getByText("Private", { exact: true }).waitFor();

      // Overflow check at this viewport: nothing in the panel should exceed its width.
      const overflow = await section.evaluate(node => node.scrollWidth > node.clientWidth + 1);
      assert.equal(overflow, false, `${theme}/${name}: panel overflows horizontally`);
      const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(pageWidth <= viewport.width + 1, `${theme}/${name}: page width ${pageWidth} exceeds viewport`);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme, `${theme}/${name}: theme applied`);
      assert.equal(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), true, `${theme}/${name}: reduced motion requested`);
      await section.screenshot({ path: join(out, `populated-${theme}-${name}.png`) });
      console.log(`Populated ${theme} ${name}: summaries, keyboard detail and overflow verified.`);
      await context.close();
    }
  }

  // 2. Failure and unavailable responses never become an empty list.
  {
    const context = await browserFixture.newContext(origin, { viewport: viewports.desktop, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.stack ?? error.message));
    page.setDefaultTimeout(7500);
    await page.route("**/api/agents", route => route.request().method() === "GET"
      ? route.fulfill({ json: { agents: [fleetAgent] } }) : route.continue());
    await page.route("**/api/private-experiments?**", route => route.fulfill({ status: 500, json: { error: "boom" } }));
    await openBusiness(page);
    await page.getByText("couldn’t be checked", { exact: false }).waitFor();
    await page.unroute("**/api/private-experiments?**");
    await page.route("**/api/private-experiments?**", route => route.fulfill({ status: 403, json: { error: "Verified Owner and Business scope required." } }));
    await page.reload();
    await page.getByText("Private experiment records are unavailable for this Business.").waitFor();
    assert.equal(await page.locator("#private-experiments .private-experiment-item").count(), 0);
    await page.unroute("**/api/private-experiments?**");
    await page.route("**/api/private-experiments?**", route => route.fulfill({ json: { availability: "available", experiments: [] } }));
    await page.reload();
    await page.getByText("No private experiments yet.", { exact: false }).waitFor();
    console.log("Failure, unavailable and confirmed-empty states verified separately.");
    await context.close();
  }

  // 3. Scope races, mismatched rows and poll drift. Held responses are released by the
  // test, so a late response from an older scope arrives after the page has moved on.
  {
    const scopeA = { workspaceId: "main", businessId: "business-a" };
    const scopeB = { workspaceId: "main", businessId: "business-b" };
    const rowB = { ...base, workspaceId: "main", businessId: "business-b", experimentId: "exp-b",
      hypothesis: "Book audits for Melbourne firms", remainingMs: 5 * 86_400_000, evidenceLevel: "estimated",
      actualCostMinor: 300, reservedCostMinor: 0, exclusions: [], evidenceRefs: [], rehearsal: null };
    const until = async check => {
      for (let i = 0; i < 120 && !(await check()); i += 1) await new Promise(resolve => setTimeout(resolve, 50));
      assert.ok(await check(), "condition reached");
    };
    const context = await browserFixture.newContext(origin, { viewport: viewports.desktop, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.stack ?? error.message));
    page.setDefaultTimeout(7500);
    await page.route("**/api/agents", route => route.request().method() === "GET"
      ? route.fulfill({ json: { agents: [fleetAgent] } }) : route.continue());
    const state = { drift: 0, holdA: false, holdB: false, mismatch: false, releaseA: null, releaseB: null };
    await page.route("**/api/private-experiments?**", async route => {
      const businessId = new URL(route.request().url()).searchParams.get("businessId");
      if (businessId === "business-b") {
        if (state.holdB) { state.holdB = false; await new Promise(resolve => { state.releaseB = resolve; }); }
        return route.fulfill({ json: { availability: "available", experiments: [rowB] } });
      }
      if (state.holdA) { state.holdA = false; await new Promise(resolve => { state.releaseA = resolve; }); }
      // remainingMs drifts on every poll, as it does on the live server.
      const rows = experiments.map(item => ({ ...item, remainingMs: Math.max(0, item.remainingMs - state.drift * 1000) }));
      if (state.mismatch) rows.push({ ...rows[0], experimentId: "exp-foreign", businessId: "business-b", hypothesis: "Foreign plan" });
      state.drift += 1;
      return route.fulfill({ json: { availability: "available", experiments: rows } });
    });
    const section = page.locator("#private-experiments");
    const poll = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const setScope = json => page.evaluate(value => {
      const meta = document.querySelector('meta[name="archipelago-private-experiment-scope"]');
      if (value) meta ? (meta.content = value) : document.head.append(Object.assign(document.createElement("meta"), { name: "archipelago-private-experiment-scope", content: value }));
      else meta?.remove();
    }, json);
    const rowOpen = () => section.getByRole("button", { name: "View plan: Sell a checklist to dental clinics" });

    await openBusiness(page);
    await rowOpen().waitFor();
    await rowOpen().focus();
    await page.keyboard.press("Enter");
    await section.locator(".private-experiment-detail h3").waitFor();

    // Remaining-time drift must not rebuild the list or move focus.
    await page.evaluate(() => {
      window.__detail = document.querySelector(".private-experiment-detail");
      window.__focus = document.activeElement;
    });
    const driftStart = state.drift;
    for (let i = 0; i < 3; i += 1) { await poll(); await page.waitForTimeout(150); }
    await until(() => state.drift >= driftStart + 3);
    assert.equal(await page.evaluate(() => window.__detail.isConnected && window.__detail === document.querySelector(".private-experiment-detail")), true, "detail survives drift polls");
    assert.equal(await page.evaluate(() => document.activeElement === window.__focus), true, "focus stays put across drift polls");
    await rowOpen().click();
    await section.locator(".private-experiment-detail").getByText("8 days left").waitFor();
    console.log("Poll drift verified: detail node and focus survive remainingMs changes.");

    // Delayed response from scope A arrives after the page has switched to scope B.
    state.holdA = true;
    await poll();
    await until(() => state.releaseA);
    state.holdB = true;
    await setScope(JSON.stringify(scopeB));
    await section.getByText("Checking private experiments", { exact: false }).waitFor();
    assert.equal(await section.getByText("Sell a checklist to dental clinics").count(), 0, "scope A rows cleared at switch");
    assert.equal(await section.locator(".private-experiment-detail").count(), 0, "scope A detail cleared at switch");
    await until(() => state.releaseB);
    state.releaseB();
    await section.getByText("Book audits for Melbourne firms").waitFor();
    state.releaseA();
    await page.waitForTimeout(400);
    assert.equal(await section.getByText("Sell a checklist to dental clinics").count(), 0, "late scope A response dropped");
    assert.equal(await section.getByText("Book audits for Melbourne firms").count(), 1, "scope B rows remain after late A response");
    console.log("Delayed scope-switch verified: late scope A response rejected.");

    // Scope lost while a request is pending: nothing from the old scope remains.
    state.releaseA = null;
    state.holdA = true;
    await setScope(JSON.stringify(scopeA));
    await until(() => state.releaseA);
    await setScope(null);
    await section.getByText("Private experiments need a verified Business scope", { exact: false }).waitFor();
    assert.equal(await section.locator(".private-experiment-item").count(), 0, "scope loss clears rows");
    state.releaseA();
    await page.waitForTimeout(300);
    assert.equal(await section.getByText("Private experiments need a verified Business scope", { exact: false }).count(), 1, "late response after scope loss ignored");
    assert.equal(await section.getByText("Sell a checklist to dental clinics").count(), 0, "late scope A rows never shown after loss");

    // Rows from another Business reject the whole response, even when scope matches.
    await setScope(JSON.stringify(scopeA));
    await rowOpen().waitFor();
    state.mismatch = true;
    await poll();
    await section.getByText("Private experiment records are unavailable for this Business.").waitFor();
    assert.equal(await section.locator(".private-experiment-item").count(), 0, "mismatched response shows no rows");
    assert.equal(await section.getByText("Foreign plan").count(), 0, "foreign row never shown");
    state.mismatch = false;
    await poll();
    await rowOpen().waitFor();
    console.log("Mismatched rows fail closed; scope loss and late responses verified.");
    await context.close();
  }

  assert.deepEqual(errors, [], `page errors: ${errors.join("\n")}`);
  console.log("Private experiment Businesses UI verified. Evidence: " + out);
} finally {
  await browserFixture.dispose();
}
