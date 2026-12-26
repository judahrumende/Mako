import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-command-funds-", allowPaid: "0" });
process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "1";
try {
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Local fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  const origin = await fixture.listen(createDashboardServer());
  assert.equal((await fetch(origin + "/api/chief/overview").then(r => r.json())).canSend, false);
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium, { headless: true });
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "/chief?new=1&theme=light");
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  await editor.fill("What are my operating funds?");
  const send = page.getByRole("button", { name: "Send message" });
  await send.click();
  const answer = page.getByText(/A\$200.*AWST/);
  await answer.waitFor();
  const original = await answer.innerText();
  assert.ok(new URL(page.url()).searchParams.has("chat"));
  await page.reload();
  await answer.waitFor();
  assert.equal(await answer.innerText(), original);
  const id = new URL(page.url()).searchParams.get("chat");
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
  assert.deepEqual(chat.messages.map(m => m.state), ["succeeded", "running", "succeeded"]);
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Chats" });
  await dialog.getByRole("searchbox").fill("A$200");
  await dialog.getByRole("link", { name: /operating funds/i }).waitFor();
  assert.deepEqual(errors, []);
  console.log("Disconnected Chief returned a dated A$200 answer, reopened it, recovered a lost acknowledgement during a running Job and found it by amount.");
} finally {
  await fixture.dispose();
}
