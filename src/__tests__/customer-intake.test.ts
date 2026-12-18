import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chromium, webkit } from "playwright";
import { createDashboardServer } from "../dashboard/server.js";
import { createConfiguredAgent } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { addSalesLead, claimSalesMail, defaultSalesDraft, finishSalesMail, qualifySalesLead, recordSalesReply, salesLead } from "../sales.js";
import { salesService } from "../dashboard/sales-service.js";
import { verifyFixtureTradingIdentity } from "./fixtures/trading-evidence.js";
import { fixtureContract } from "./fixtures/supplier-contract.js";

let home: string;
let server: ReturnType<typeof createDashboardServer>;
let origin: string;
const inbox = new Map<string, { link: string; code: string }>();
async function start() {
  server = createDashboardServer(undefined, { deliver: (email, message) => { inbox.set(email, message); } });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local listener");
  origin = `http://127.0.0.1:${address.port}`;
}
async function stop() {
  await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
}
async function post(path: string, data: unknown, cookie?: string) {
  return fetch(origin + path, { method: "POST", headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(data) });
}
async function buyer(name: string) {
  const { lead } = addSalesLead({ organization: name, sourceUrl: `https://${name}.example.org`, evidence: "Private referral" });
  const email = `${name}@example.org`;
  qualifySalesLead(lead.id, email, "Requested an offer", { requestedAt: Date.now() }, "sales@example.net");
  const draft = defaultSalesDraft(lead.id, "USD", new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
  claimSalesMail(draft.id, "sales@example.net", true);
  finishSalesMail(draft.id, { id: `quote-${name}`, threadId: `thread-${name}` });
  const replyId = `reply-${name}`;
  recordSalesReply(lead.id, { id: replyId, from: email, receivedAt: Date.now(), text: `I accept quote ${draft.id}` },
    { account: "sales@example.net", threadId: `thread-${name}`, mode: "all" });
  const files = { beforeName: "Old prices.csv", afterName: "New prices.CSV", before: `sku,unit_price\n${name},10`, after: `sku,unit_price\n${name},12` };
  await salesService({ action: "invoice", id: lead.id, replyId, approved: true, approvedFiles: true, contract: fixtureContract, ...files });
  const [order] = salesLead(lead.id).orderHistory;
  return { leadId: lead.id, orderId: order.orderId, email, files };
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "customer-intake-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture", accessToken: "token", refreshToken: "refresh", check: { state: "connected", at: Date.now() }, email: "sales@example.net", expiresAt: Date.now() + 120_000 }));
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review orders.", openRouterKey: "fixture" });
  withFinance(f => {
    f.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
    f.saveBusinessIdentity({ name: "Fixture", abn: "51824753556", contact: "owner@example.net", gst: "not-registered", approved: true });
  });
  verifyFixtureTradingIdentity({ name: "Fixture", abn: "51824753556", contact: "owner@example.net", gst: "not-registered" });
  inbox.clear();
  await start();
});
afterEach(async () => {
  await stop();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("delivers access to the verified buyer inbox and consumes the link once", async () => {
  const a = await buyer("alpha");
  const response = await post("/api/customer-intake/owner", { action: "invite", leadId: a.leadId, orderId: a.orderId });
  expect(response.status).toBe(200);
  expect(await response.json()).not.toHaveProperty("code");
  const invite = inbox.get(a.email)!;
  expect(invite).toBeDefined();
  const token = new URL(invite.link).hash.slice(1);
  origin = new URL(invite.link).origin;
  const login = await post("/api/customer-intake/session", { token, code: invite.code });
  expect(login.status).toBe(200);
  expect(login.headers.get("set-cookie")).toContain("HttpOnly");
  expect((await post("/api/customer-intake/session", { token, code: invite.code })).status).toBe(404);
});

async function invite(a: Awaited<ReturnType<typeof buyer>>) {
  const response = await post("/api/customer-intake/owner", { action: "invite", leadId: a.leadId, orderId: a.orderId });
  expect(response.status).toBe(200);
  const grant = await response.json() as { id: string };
  const message = inbox.get(a.email)!;
  return { ...grant, ...message };
}
async function login(message: { link: string; code: string }) {
  origin = new URL(message.link).origin;
  const response = await post("/api/customer-intake/session", { token: new URL(message.link).hash.slice(1), code: message.code });
  expect(response.status).toBe(200);
  return response.headers.get("set-cookie")!.split(";")[0];
}
async function get(path: string, cookie?: string) {
  return fetch(origin + path, { headers: cookie ? { cookie } : {} });
}

it("isolates two buyers and validates idempotent uploads through the customer listener", async () => {
  const owner = origin;
  const a = await buyer("alpha"), b = await buyer("beta");
  const first = await invite(a), second = await invite(b);
  const ca = await login(first), cb = await login(second);
  expect(await (await get("/api/customer-intake", ca)).json()).toMatchObject({ orderId: a.orderId, state: "awaiting_payment" });
  expect(await (await get("/api/customer-intake", cb)).json()).toMatchObject({ orderId: b.orderId });
  expect((await get("/api/customer-intake?orderId=" + b.orderId, ca)).status).toBe(200);
  expect(await (await get("/api/customer-intake?orderId=" + b.orderId, ca)).text()).not.toContain(b.orderId);
  expect((await get("/api/sales")).status).toBe(404);
  expect((await get("/api/customer-intake/download?format=csv", ca)).status).toBe(404);
  const upload = { requestId: "upload-001", side: "before", name: "Old.csv", content: a.files.before };
  expect((await post("/api/customer-intake/upload", { ...upload, content: "sku,unit_price\nalpha,nope" }, ca)).status).toBe(400);
  expect(await (await post("/api/customer-intake/upload", upload, ca)).json()).toMatchObject({ saved: true, replay: false });
  expect(await (await post("/api/customer-intake/upload", upload, ca)).json()).toMatchObject({ saved: true, replay: true });
  expect((await post("/api/customer-intake/upload", { ...upload, content: b.files.before }, ca)).status).toBe(409);
  expect((await post("/api/customer-intake/upload", { requestId: "upload-002", side: "after", name: "New.csv", content: a.files.after }, ca)).status).toBe(200);
  expect(await (await get("/api/customer-intake/validation", ca)).json()).toEqual({ state: "matches_approved" });
  expect(await (await get("/api/customer-intake/validation", cb)).json()).toEqual({ state: "waiting_for_files" });
  origin = owner;
});

it("rejects altered quotes and persists requests, sessions and revocation across restart", async () => {
  const owner = origin;
  const a = await buyer("alpha");
  const invitation = await invite(a);
  const cookie = await login(invitation);
  const customerOrigin = origin;
  const view = await (await get("/api/customer-intake", cookie)).json() as { quoteDigest: string };
  const request = { requestId: "request-001", kind: "quote_acknowledgement", body: "", quoteDigest: view.quoteDigest };
  expect((await post("/api/customer-intake/request", { ...request, quoteDigest: "altered" }, cookie)).status).toBe(404);
  expect((await post("/api/customer-intake/request", request, cookie)).status).toBe(200);
  expect(await (await post("/api/customer-intake/request", request, cookie)).json()).toMatchObject({ replay: true });
  expect((await post("/api/customer-intake/request", { requestId: "request-002", kind: "privacy", body: "Please explain retention." }, cookie)).status).toBe(200);
  await stop();
  await start();
  const newOwner = origin;
  const ready = await post("/api/customer-intake/owner", { action: "ready" });
  expect(await ready.json()).toEqual({ origin: customerOrigin });
  origin = customerOrigin;
  expect(await (await get("/api/customer-intake", cookie)).json()).toMatchObject({
    orderId: a.orderId, requests: [{ kind: "quote_acknowledgement" }, { kind: "privacy" }]
  });
  origin = newOwner;
  const review = await post("/api/customer-intake/owner", { action: "review", id: invitation.id });
  expect(await review.json()).toMatchObject({ orderId: a.orderId, requests: [{ kind: "quote_acknowledgement" }, { kind: "privacy" }] });
  expect((await post("/api/customer-intake/owner", { action: "revoke", id: invitation.id })).status).toBe(200);
  origin = customerOrigin;
  expect((await get("/api/customer-intake", cookie)).status).toBe(404);
  expect((await post("/api/customer-intake/request", request, cookie)).status).toBe(404);
  void owner;
});

it("expires links and sessions and locks repeated incorrect codes", async () => {
  const owner = origin;
  const a = await buyer("alpha");
  const invitation = await invite(a);
  origin = new URL(invitation.link).origin;
  const token = new URL(invitation.link).hash.slice(1);
  const wrong = invitation.code === "11111111" ? "22222222" : "11111111";
  for (let i = 0; i < 5; i++) expect((await post("/api/customer-intake/session", { token, code: wrong })).status).toBe(404);
  expect((await post("/api/customer-intake/session", { token, code: invitation.code })).status).toBe(404);
  origin = owner;
  const fresh = await invite(a);
  const cookie = await login(fresh);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 16 * 60_000);
  try {
    expect((await get("/api/customer-intake", cookie)).status).toBe(404);
    expect((await post("/api/customer-intake/session", { token: new URL(fresh.link).hash.slice(1), code: fresh.code })).status).toBe(404);
  } finally { clock.mockRestore(); }
});

it("serves only a verified paid delivery and removes download access after reversal", async () => {
  const { orderOperations } = await import("../order-operations.js");
  const a = await buyer("alpha");
  const b = await buyer("beta");
  const first = await invite(a), second = await invite(b);
  const ca = await login(first), cb = await login(second);
  const orders = orderOperations("chief-of-staff");
  await orders.settle(a.orderId, { statementId: "fixture-alpha", amountCents: 29900, receivedAt: Date.now() - 1 });
  await orders.prepareDelivery(a.orderId);
  await orders.recordDelivery(a.orderId, "fixture-receipt");
  expect((await get("/api/customer-intake/download?format=csv", ca)).status).toBe(200);
  expect((await get("/api/customer-intake/download?format=csv", cb)).status).toBe(404);
  await orders.reverse(a.orderId, "Fixture reversal");
  expect((await get("/api/customer-intake/download?format=csv", ca)).status).toBe(404);
  expect(await (await get("/api/customer-intake", ca)).json()).toMatchObject({ state: "reversed", canDownload: false });
});

it.each([
  ["Chromium", "light"], ["Chromium", "dark"],
  ["WebKit", "light"], ["WebKit", "dark"],
] as const)("opens the narrow customer intake in %s with %s theme %s", async (name, theme) => {
  const a = await buyer("alpha");
  const invitation = await invite(a);
  const browser = await (name === "Chromium" ? chromium : webkit).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 760 }, colorScheme: theme, reducedMotion: "reduce" });
    await page.goto(invitation.link);
    await page.getByLabel("Access code").fill(invitation.code);
    await page.getByRole("button", { name: "Open intake" }).click();
    await expect.poll(() => page.getByText("Order details").isVisible()).toBe(true);
    await page.getByLabel("CSV file").setInputFiles({ name: "Old.csv", mimeType: "text/csv", buffer: Buffer.from(a.files.before) });
    await page.getByRole("button", { name: "Upload file" }).click();
    await expect.poll(() => page.getByText("Waiting for both exports.").isVisible()).toBe(true);
    await page.getByLabel("Request type").selectOption("support");
    await page.getByLabel("Details").fill("Please review the files.");
    await page.getByRole("button", { name: "Submit request" }).click();
    await expect.poll(() => page.getByText(/support ·/).isVisible()).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(new URL(page.url()).hash).toBe("");
  } finally { await browser.close(); }
}, 30_000);

it("retries an interrupted upload without creating a partial or duplicate file", async () => {
  const { connect } = await import("node:net");
  const a = await buyer("alpha");
  const cookie = await login(await invite(a));
  const url = new URL(origin);
  await new Promise<void>((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname, () => {
      socket.write(`POST /api/customer-intake/upload HTTP/1.1\r\nHost: ${url.host}\r\nOrigin: ${origin}\r\nCookie: ${cookie}\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"requestId":"upload-001","side":"before"`);
      setTimeout(() => { socket.destroy(); resolve(); }, 30);
    });
    socket.on("error", reject);
  });
  const upload = { requestId: "upload-001", side: "before", name: "Old.csv", content: a.files.before };
  expect(await (await get("/api/customer-intake", cookie)).json()).toMatchObject({ uploads: [] });
  expect(await (await post("/api/customer-intake/upload", upload, cookie)).json()).toEqual({ saved: true, replay: false });
  expect(await (await post("/api/customer-intake/upload", upload, cookie)).json()).toEqual({ saved: true, replay: true });
  expect(await (await get("/api/customer-intake", cookie)).json()).toMatchObject({ uploads: [{ side: "before", name: "Old.csv" }] });
});

it("records separate buyer acceptance of the delivered revision and blocks acceptance after reversal", async () => {
  const { orderOperations } = await import("../order-operations.js");
  const a = await buyer("alpha");
  const cookie = await login(await invite(a));
  const orders = orderOperations("chief-of-staff");
  const premature = { requestId: "acceptance-001", revision: "unavailable" };
  expect((await post("/api/customer-intake/acceptance", premature, cookie)).status).toBe(404);
  await orders.settle(a.orderId, { statementId: "fixture-alpha", amountCents: 29900, receivedAt: Date.now() - 1 });
  await orders.prepareDelivery(a.orderId);
  await orders.recordDelivery(a.orderId, "fixture-receipt");
  const view = await (await get("/api/customer-intake", cookie)).json() as { reports: { revision: string }[] };
  expect(view.reports).toHaveLength(1);
  const acceptance = { requestId: "acceptance-001", revision: view.reports[0].revision };
  expect(await (await post("/api/customer-intake/acceptance", acceptance, cookie)).json()).toMatchObject({ accepted: true, replay: false });
  expect(await (await post("/api/customer-intake/acceptance", acceptance, cookie)).json()).toMatchObject({ accepted: true, replay: true });
  expect(await (await get("/api/customer-intake", cookie)).json()).toMatchObject({ reports: [{ accepted: true }] });
  await orders.reverse(a.orderId, "Fixture reversal");
  expect((await post("/api/customer-intake/acceptance", acceptance, cookie)).status).toBe(404);
});

it("lists and downloads only sent verified correction revisions and accepts the selected revision", async () => {
  const { orderOperations } = await import("../order-operations.js");
  const a = await buyer("alpha");
  const cookie = await login(await invite(a));
  const orders = orderOperations("chief-of-staff");
  await orders.settle(a.orderId, { statementId: "fixture-alpha", amountCents: 29900, receivedAt: Date.now() - 1 });
  await orders.prepareDelivery(a.orderId);
  await orders.recordDelivery(a.orderId, "fixture-receipt");
  const original = (await (await get("/api/customer-intake", cookie)).json() as { reports: { revision: string }[] }).reports[0];
  await salesService({ action: "record-outcome", id: a.leadId, orderId: a.orderId, requestId: "correction-fixture",
    kind: "correction", evidence: "Buyer requested corrected prices.", minutes: 0, approved: true,
    correctionDeadline: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
    agreementEvidence: "Buyer agreed to correct the prices." });
  const correction = await salesService({ action: "draft-correction", id: a.leadId, orderId: a.orderId,
    evidence: "Buyer approved corrected prices.", approved: true, approvedFiles: true,
    beforeName: "old.csv", afterName: "new.csv", before: "sku,unit_price\nalpha,10", after: "sku,unit_price\nalpha,13" });
  const message = correction as { id: string; correctionVersion: string };
  expect((await (await get("/api/customer-intake", cookie)).json() as { reports: unknown[] }).reports).toHaveLength(1);
  claimSalesMail(message.id, "sales@example.net", true);
  finishSalesMail(message.id, { id: "correction-sent", threadId: "thread-alpha" });
  const view = await (await get("/api/customer-intake", cookie)).json() as { reports: { revision: string }[] };
  expect(view.reports.map(report => report.revision)).toEqual([original.revision, message.correctionVersion]);
  expect((await post("/api/customer-intake/acceptance", { requestId: "accept-outdated", revision: original.revision }, cookie)).status).toBe(404);
  expect(await (await get("/api/customer-intake/download?format=csv&revision=" + message.correctionVersion, cookie)).text()).toContain("13.00");
  expect((await post("/api/customer-intake/acceptance", { requestId: "accept-corrected", revision: message.correctionVersion }, cookie)).status).toBe(200);
  await orders.reverse(a.orderId, "Fixture reversal");
  expect((await get("/api/customer-intake/download?format=csv&revision=" + message.correctionVersion, cookie)).status).toBe(404);
});

it("retains order requests and acceptance after a fresh invitation without creating a repeat order", async () => {
  const owner = origin;
  const { orderOperations } = await import("../order-operations.js");
  const a = await buyer("alpha");
  const first = await invite(a);
  const cookie = await login(first);
  const orders = orderOperations("chief-of-staff");
  await orders.settle(a.orderId, { statementId: "fixture-alpha", amountCents: 29900, receivedAt: Date.now() - 1 });
  await orders.prepareDelivery(a.orderId);
  await orders.recordDelivery(a.orderId, "fixture-receipt");
  const view = await (await get("/api/customer-intake", cookie)).json() as { reports: { revision: string }[] };
  await post("/api/customer-intake/acceptance", { requestId: "accept-original", revision: view.reports[0].revision }, cookie);
  await post("/api/customer-intake/request", { requestId: "repeat-request", kind: "repeat_order", body: "Please quote next month." }, cookie);
  origin = owner;
  const second = await invite(a);
  const fresh = await login(second);
  expect((await get("/api/customer-intake", cookie)).status).toBe(404);
  expect(await (await get("/api/customer-intake", fresh)).json()).toMatchObject({
    reports: [{ accepted: true }], requests: [{ kind: "repeat_order" }],
  });
  expect(salesLead(a.leadId).orderHistory).toHaveLength(1);
});

it.each([
  ["Chromium", "light"], ["Chromium", "dark"],
  ["WebKit", "light"], ["WebKit", "dark"],
] as const)("accepts the delivered report in the %s portal with %s theme", async (name, theme) => {
  const { orderOperations } = await import("../order-operations.js");
  const a = await buyer("alpha");
  const invitation = await invite(a);
  const orders = orderOperations("chief-of-staff");
  await orders.settle(a.orderId, { statementId: "fixture-alpha", amountCents: 29900, receivedAt: Date.now() - 1 });
  await orders.prepareDelivery(a.orderId);
  await orders.recordDelivery(a.orderId, "fixture-receipt");
  const browser = await (name === "Chromium" ? chromium : webkit).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 760 }, colorScheme: theme, reducedMotion: "reduce" });
    page.on("dialog", dialog => { void dialog.accept(); });
    await page.goto(invitation.link);
    await page.getByLabel("Access code").fill(invitation.code);
    await page.getByRole("button", { name: "Open intake" }).click();
    await page.getByRole("heading", { name: "Original report" }).waitFor();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download CSV" }).click();
    expect((await downloadPromise).suggestedFilename()).toBe("supplier-audit.csv");
    await page.getByRole("button", { name: "Accept this report" }).click();
    await page.locator("#report-list").getByText("Acceptance recorded.").waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await browser.close(); }
}, 45_000);
