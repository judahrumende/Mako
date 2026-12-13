import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { customerRecords } from "../customer-records.js";
import { addSalesLead, claimSalesMail, defaultSalesDraft, finishSalesMail, recordSalesReply, salesLead } from "../sales.js";

let home: string;
let id: string;
const email = "buyer@example.net";
const sender = "sales@example.org";
const grant = { action: "qualify", email, sender, purpose: "quote", channel: "email", basis: "request",
  consent: "Buyer asked us to email a supplier audit quote.", approved: true };

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-permission-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  id = addSalesLead({ organization: "Buyer", sourceUrl: "https://example.net", evidence: "Public directory" }).lead.id;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("checks the original Gmail thread for withdrawals before dispatch, even between polls", async () => {
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture",
    accessToken: "token", refreshToken: "refresh", email: sender, expiresAt: Date.now() + 120_000 }));
  await salesService({ ...grant, id });
  const first = defaultSalesDraft(id);
  claimSalesMail(first.id, sender, true).beforeSend();
  finishSalesMail(first.id, { id: "receipt", threadId: "thread" });
  recordSalesReply(id, { id: "new", from: email, text: "Please quote in AUD", receivedAt: Date.now() });
  await salesService({ ...grant, id, consent: "Buyer asked for AUD." });
  const next = defaultSalesDraft(id, "AUD");
  let sent = false;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/messages/send")) {
      sent = true;
      return Response.json({ id: "second", threadId: "thread" });
    }
    return Response.json({ id: "thread", messages: [{ id: "withdraw", internalDate: String(Date.now()), payload: {
      mimeType: "text/plain", headers: [{ name: "From", value: email }, { name: "Message-ID", value: "<stop@example.net>" }],
      body: { data: Buffer.from("Please remove me.").toString("base64url") },
    } }] });
  });
  await expect(salesService({ action: "send", id: next.id, approved: true })).rejects.toThrow(/permission/);
  expect(sent).toBe(false);
  expect(salesLead(id).stage).toBe("declined");
  expect(salesLead(id).messages.at(-1)?.state).toBe("draft");
});

it("does not qualify a listing, an introduction, an expired referral or an unrelated request", async () => {
  const requestedAt = Date.now() - 31 * 86_400_000;
  for (const other of [{ basis: "public" }, { basis: "referral" }, { basis: "referral", directOptIn: true, requestedAt },
    { purpose: "support" }, { channel: "phone" }]) {
    await expect(salesService({ ...grant, id, ...other })).rejects.toThrow();
    expect(salesLead(id).stage).toBe("found");
  }
});

it("keeps the direct opt-in and sender with an uncertain response across reopen and reconciliation", async () => {
  const requestedAt = Date.now() - 1000;
  await salesService({ ...grant, id, basis: "referral", directOptIn: true, requestedAt });
  const draft = defaultSalesDraft(id);
  expect(() => claimSalesMail(draft.id, "another@example.org", true)).toThrow(/mailbox/);
  claimSalesMail(draft.id, sender, true).beforeSend();
  finishSalesMail(draft.id);
  const permission = { recipient: email, sender, purpose: "quote", channel: "email", basis: "referral",
    requestedAt, expiresAt: requestedAt + 30 * 86_400_000, proof: grant.consent };
  await salesService({ ...grant, id, consent: "A different request" });
  await expect(salesService()).resolves.toMatchObject({ leads: [{ messages: [{ state: "unconfirmed", permission }] }] });
  const restarted = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { salesLead } from "./src/sales.ts";
    process.stdout.write(JSON.stringify(salesLead(process.argv[1]).messages));
  `, id], { encoding: "utf8" });
  expect(JSON.parse(restarted)).toMatchObject([{ state: "unconfirmed", permission }]);
  expect(() => claimSalesMail(draft.id, sender, true)).toThrow();
  finishSalesMail(draft.id, { id: "receipt", threadId: "thread" });
  expect(salesLead(id).messages).toMatchObject([{ state: "sent", permission }]);
});

it("keeps a withdrawal effective for Gmail aliases without granting authority across addresses", async () => {
  const alias = "a.b+referral@googlemail.com";
  await salesService({ ...grant, id, email: alias });
  customerRecords({ kind: "customer", leadId: id, email: alias }).withdrawPermission();
  const other = addSalesLead({ organization: "Another team", sourceUrl: "https://second.example", evidence: "Referral" });
  await expect(salesService({ ...grant, id: other.lead.id, email: "ab@gmail.com" })).rejects.toThrow(/opted out/);
});

it("binds an Owner-confirmed request to the connected mailbox even before the first send", async () => {
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture",
    accessToken: "token", refreshToken: "refresh", email: sender, expiresAt: Date.now() + 120_000 }));
  await salesService({ ...grant, id, sender: undefined });
  const draft = defaultSalesDraft(id);
  expect(() => claimSalesMail(draft.id, "another@example.org", true)).toThrow(/mailbox/);
});

it("requires a fresh quote permission after an unrelated reply and rechecks it during preparation", async () => {
  await salesService({ ...grant, id });
  const draft = defaultSalesDraft(id);
  claimSalesMail(draft.id, sender, true).beforeSend();
  finishSalesMail(draft.id, { id: "receipt", threadId: "thread" });
  recordSalesReply(id, { id: "support", from: email, text: "Where is your privacy policy?", receivedAt: Date.now() });
  const next = defaultSalesDraft(id);
  expect(() => claimSalesMail(next.id, sender, true)).toThrow(/permission/);
  await salesService({ ...grant, id, consent: "Buyer requested a new quote by phone." });
  const preparing = claimSalesMail(next.id, sender, true);
  await salesService({ ...grant, id, consent: "Buyer changed the request during preparation." });
  expect(() => preparing.beforeSend()).toThrow(/permission/);
});
