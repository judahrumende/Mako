import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import {
  addSalesLead, claimSalesMail, defaultSalesDraft, finishSalesMail, recordSalesReply, qualifySalesLead, restartSalesDemandTest, salesLead,
} from "../sales.js";
import { createDashboardServer } from "../dashboard/server.js";
import { beginMailSignIn, completeMailSignIn } from "../sales-mail.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sales-replacement-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function outdatedOffer() {
  const { lead } = addSalesLead({ organization: "Buyer", sourceUrl: "https://buyer.example", evidence: "Requested quote" });
  qualifySalesLead(lead.id, "buyer@buyer.example", "Requested this exact comparison");
  const draft = defaultSalesDraft(lead.id, "AUD");
  restartSalesDemandTest({ hypothesis: "Smaller supplier audit", approved: true, offerVersion: "small" });
  return { id: lead.id, draftId: draft.id };
}

it("[AQ-05] requires replacement and fresh approval when the audit terms change", async () => {
  const original = outdatedOffer();
  const claim = (id: string, approved: boolean) => claimSalesMail(id, "sales@example.org", approved);
  expect(() => claim(original.draftId, true)).toThrow(/replace/i);
  await expect(salesService()).resolves.toMatchObject({
    leads: [{ messages: [{ id: original.draftId, actions: ["replace"] }] }],
  });
  const replacement = await salesService({ action: "replace-draft", ...original });
  const { id } = salesLead(original.id).messages[0];
  expect(id).not.toBe(original.draftId);
  expect(replacement).toMatchObject({ id, body: expect.stringContaining("AUD $99.00"), quoteCurrency: "AUD", actions: ["mailbox-needed"] });
  expect(() => claim(original.draftId, true)).toThrow();
  await expect(salesService({ action: "replace-draft", ...original })).rejects.toThrow(/current draft/);
  expect(() => claim(id, false)).toThrow(/approve/i);
  await expect(salesService({ action: "send", id, approved: true })).rejects.toThrow(/mailbox/i);
});

it("requires a fresh review for a later buyer reply and retains the original mailbox", async () => {
  const { lead: { id } } = addSalesLead({ organization: "Buyer", sourceUrl: "https://buyer.example", evidence: "Requested quote" });
  const from = "buyer@buyer.example";
  const account = "original@example.org";
  qualifySalesLead(id, from, "Requested this exact comparison");
  const first = defaultSalesDraft(id);
  claimSalesMail(first.id, account, true);
  finishSalesMail(first.id, { id: "outgoing", threadId: "thread" });
  const reply = (key: string) => recordSalesReply(id, { id: key, from, text: "Please confirm", receivedAt: Date.now() });
  reply("one");
  const draft = defaultSalesDraft(id);
  reply("two");
  expect(() => claimSalesMail(draft.id, account, true)).toThrow(/replace/i);
  await connectMailbox("http://127.0.0.1");
  const fresh = await salesService({ action: "replace-draft", id, draftId: draft.id });
  const replacement = salesLead(id).messages.at(-1)!;
  expect(fresh).toMatchObject({ id: replacement.id, replyId: "two", actions: ["mailbox-needed"] });
  await expect(salesService({ action: "send", id: replacement.id, approved: true })).rejects.toThrow(/original business mailbox/);
  expect(claimSalesMail(replacement.id, account, true)).toMatchObject({ remoteReplyId: "two", threadId: "thread" });
});

async function connectMailbox(origin: string) {
  const auth = new URL(beginMailSignIn(origin, "client", "secret"));
  vi.stubGlobal("fetch", async (url: string) => {
    if (String(url).endsWith("/profile")) return Response.json({ emailAddress: "sales@example.org" });
    if (String(url) !== "https://oauth2.googleapis.com/token") throw Error("Unexpected request");
    return Response.json({ access_token: "fixture", refresh_token: "refresh", expires_in: 3600,
      token_type: "Bearer", scope: auth.searchParams.get("scope") });
  });
  try {
    const query = new URLSearchParams({ state: auth.searchParams.get("state")!, code: "fixture" });
    expect(await completeMailSignIn(query)).toContain("gmail=connected");
  } finally {
    vi.unstubAllGlobals();
  }
}

it.each([
  ["chromium", "light"], ["chromium", "dark"], ["webkit", "light"], ["webkit", "dark"],
] as const)("focuses replacement terms with current mailbox actions in %s %s", async (engine, theme) => {
  const original = outdatedOffer();
  const server = createDashboardServer();
  const browser = await ({ chromium, webkit })[engine].launch();
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Expected local listener");
    const origin = `http://127.0.0.1:${address.port}`;
    const page = await browser.newPage(theme === "dark"
      ? { viewport: { width: 390, height: 844 }, reducedMotion: "reduce" } : {});
    page.setDefaultTimeout(10000);
    await page.goto(`${origin}/jobs/sales?lead=${original.id}&theme=${theme}`, { waitUntil: "domcontentloaded" });
    const replace = page.getByRole("button", { name: "Replace outdated draft" });
    await replace.waitFor();
    await connectMailbox(origin);
    await replace.press("Enter");
    await page.getByRole("button", { name: "Approve and send email" }).waitFor();
    expect(await page.locator(":focus").innerText()).toContain("AUD $99.00");
    expect(await page.getByLabel(/I approve this exact message/).isChecked()).toBe(false);
  } finally {
    await browser.close();
    server.close();
  }
}, 30000);
