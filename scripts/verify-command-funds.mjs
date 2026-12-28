import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-command-funds-", allowPaid: "0" });
process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_FINANCE = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO = "1";
try {
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Local fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  const { updateWallet } = await import("../src/dashboard/pay-wallet.ts");
  updateWallet({ kind: "issue", holder: "Fixture Owner" });
  updateWallet({ kind: "deposit", id: crypto.randomUUID(), amount: "800", detail: "Fixture deposit",
    confirmed: true, settled: true, seed: 20000, version: null });
  const origin = await fixture.listen(createDashboardServer());
  const wallet = () => fetch(origin + "/api/pay-wallet").then(r => r.json());
  const before = await wallet();
  assert.equal(before.balance, 80000);
  assert.equal((await fetch(origin + "/api/chief/overview").then(r => r.json())).canSend, false);
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium, { headless: true });
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const legacy = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/messages")) legacy.push(request.url());
  });
  await page.goto(origin + "/chief?new=1&theme=light");
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  await editor.fill("What are my operating funds?");
  const send = page.getByRole("button", { name: "Send message" });
  await send.click();
  const answer = page.getByText(/Your operating funds are A\$200.*AWST/);
  await answer.waitFor();
  const original = await answer.innerText();
  assert.ok(new URL(page.url()).searchParams.has("chat"));
  await page.reload();
  await answer.waitFor();
  assert.equal(await answer.innerText(), original);
  const id = new URL(page.url()).searchParams.get("chat");
  const question = "What would happen if I gave you A$500 more?";
  let simulationAccepted = 0;
  await page.route("**/api/chief/commands", async route => {
    const result = await route.fetch();
    assert.equal(result.status(), 200);
    simulationAccepted++;
    await route.abort();
  }, { times: 1 });
  await editor.fill(question);
  await send.click();
  const comparison = page.getByRole("table", { name: "Simulation · No changes made" });
  await comparison.waitFor();
  assert.equal(simulationAccepted, 1);
  const row = name => comparison.getByRole("row", { name });
  const cells = name => row(name).getByRole("cell").allInnerTexts();
  assert.deepEqual(await cells(/Operating funds/), ["A$200", "A$700"]);
  assert.deepEqual(await cells(/Protected reserve/), ["A$50", "A$50"]);
  assert.deepEqual(await cells(/Pilot ceiling.*assumption/i), ["A$100", "A$100"]);
  for (const name of [/Additional profit/, /Additional Owner payout/]) {
    assert.equal((await cells(name)).at(-1), "Unknown");
  }
  await page.getByText(/Assumes the initial pilot policy/).waitFor();
  const output = await comparison.innerText();
  await page.reload();
  await comparison.waitFor();
  assert.equal(await comparison.innerText(), output);
  await editor.fill("What have I earned, what can I spend and what have I actually received?");
  await send.click();
  await page.getByText(/Reconciled net profit/).first().waitFor();
  await editor.fill("Which Businesses qualify?");
  await send.click();
  await page.getByText(/Business records are unavailable|of \d+ assessed/).first().waitFor();
  async function rejected(text, status) {
    await editor.fill(text);
    const response = page.waitForResponse(r => r.url() === origin + "/api/chief/commands" && r.request().method() === "POST");
    await send.click();
    assert.equal((await response).status(), status);
    await page.waitForFunction(element => !element.readOnly && !element.disabled, await editor.elementHandle());
    assert.equal(await editor.inputValue(), text);
    await page.locator("#chief-send-error").waitFor();
  }
  await rejected("What would happen if I gave you A$500.001 more?", 422);
  await rejected("Yes, do it", 422);
  await rejected("Allocate it", 422);
  await rejected("Allocate A$500 from my Owner wallet", 403);
  assert.equal(await page.getByRole("button", { name: "Allocate A$500", exact: true }).count(), 0);
  process.env.ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS = "0";
  await rejected(question, 422);
  process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "0";
  await page.reload();
  await comparison.waitFor();
  await rejected("What are my operating funds?", 403);
  process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "1";
  assert.deepEqual(await wallet(), before);
  assert.deepEqual((await fetch(origin + "/api/jobs").then(r => r.json())).jobs, []);
  const { submitAgentMessage } = await import("../src/conversations/conversation-admission.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const messageId = crypto.randomUUID();
  submitAgentMessage("chief-of-staff", id, { id: messageId, text: "Investigate delivery times" });
  const db = new Database(stateFile(directory));
  try {
    const now = Date.now();
    assert.ok(new JobStore(db, false).claim(now, now + 600000, false, "chief-chat-" + messageId));
  } finally { db.close(); }
  await page.goto(origin + "/chief?theme=dark&chat=" + id);
  await page.getByText("Investigate delivery times", { exact: true }).first().waitFor();
  let accepted = 0;
  await page.route("**/api/chief/commands", async route => {
    const result = await route.fetch();
    assert.equal(result.status(), 200);
    accepted++;
    await route.abort();
  });
  await editor.fill("What are my operating funds?");
  await editor.press("Enter");
  await answer.nth(1).waitFor();
  assert.equal(accepted, 1);
  await page.waitForFunction(element => element.value === "" && !element.readOnly, await editor.elementHandle());
  const chat = await fetch(origin + "/api/chief/conversations/" + id).then(r => r.json());
  assert.deepEqual(chat.messages.map(m => m.state), ["succeeded", "succeeded", "succeeded", "succeeded", "running", "succeeded"]);
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Chats" });
  await dialog.getByRole("searchbox").fill("A$200");
  await dialog.getByRole("link", { name: /operating funds/i }).waitFor();
  assert.deepEqual(legacy, []);
  assert.deepEqual(errors, []);
  console.log("Disconnected Chief recovered the A$200 → A$700 simulation after a lost acknowledgement, reopened it, answered finance and portfolio reads, preserved rejected drafts, and checked funds during a running Job. No message fallback.");
} finally {
  await fixture.dispose();
}
