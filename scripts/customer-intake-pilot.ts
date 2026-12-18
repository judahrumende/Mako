import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

// Always use a new disposable home. No customer data or live delivery adapter.
const home = mkdtempSync(join(tmpdir(), "archipelago-intake-pilot-"));
process.env.ARCHIPELAGO_HOME = home;
process.env.ARCHIPELAGO_ALLOW_PAID = "0";
delete process.env.ARCHIPELAGO_FIXTURE_URL;
const { createDashboardServer } = await import("../src/dashboard/server.js");
const { createConfiguredAgent } = await import("../src/local-config.js");
const { withFinance } = await import("../src/manual-finance.js");
const { privateWrite } = await import("../src/inference/chatgpt-session.js");
const sales = await import("../src/sales.js");
const { salesService } = await import("../src/dashboard/sales-service.js");
const { fixtureContract } = await import("../src/__tests__/fixtures/supplier-contract.js");

const inbox = join(home, "fixture-inboxes");
mkdirSync(inbox, { mode: 0o700 });
const inboxFile = (email: string) => join(inbox, createHash("sha256").update(email).digest("hex") + ".json");
const server = createDashboardServer(undefined, {
  deliver(email, invitation) {
    writeFileSync(inboxFile(email), JSON.stringify({ to: email, ...invitation }, null, 2), { mode: 0o600 });
  }
});
try {
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "fixture", clientSecret: "fixture",
    accessToken: "fixture", refreshToken: "fixture", check: { state: "connected", at: Date.now() },
    email: "sales@example.net", expiresAt: Date.now() + 120_000 }));
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review orders.", openRouterKey: "fixture" });
  withFinance(f => {
    f.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
    f.saveBusinessIdentity({ name: "Fixture", abn: "51824753556", contact: "owner@example.net", gst: "not-registered", approved: true });
  });
  const identity = { name: "Fixture", abn: "51824753556", contact: "owner@example.net", gst: "not-registered" };
  const checkedAt = Date.now();
  const keys = { register: generateKeyPairSync("ed25519"), adviser: generateKeyPairSync("ed25519") };
  for (const kind of ["register", "adviser"] as const) {
    process.env[`ARCHIPELAGO_${kind.toUpperCase()}_PUBLIC_KEY`] = keys[kind].publicKey.export({ type: "spki", format: "pem" }).toString();
    const payload = JSON.stringify({ ...identity, kind, checkedAt, reference: `fixture-${kind}-1`,
      ...(kind === "register" ? { active: true, gstRegistered: false }
        : { registerReference: "fixture-register-1", outcome: "reviewed" }) });
    const signature = sign(null, Buffer.from(payload), keys[kind].privateKey).toString("base64");
    withFinance(f => f.importTradingEvidence({ approved: true, expectedRevision: 1, evidence: { payload, signature } }));
  }
  const email = "alpha@example.org";
  const { lead } = sales.addSalesLead({ organization: "Alpha fixture", sourceUrl: "https://alpha.example.org", evidence: "Fixture referral" });
  sales.qualifySalesLead(lead.id, email, "Requested an offer", { requestedAt: Date.now() }, "sales@example.net");
  const draft = sales.defaultSalesDraft(lead.id, "USD", new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
  sales.claimSalesMail(draft.id, "sales@example.net", true);
  sales.finishSalesMail(draft.id, { id: "fixture-quote", threadId: "fixture-thread" });
  sales.recordSalesReply(lead.id, { id: "fixture-reply", from: email, receivedAt: Date.now(), text: `I accept quote ${draft.id}` },
    { account: "sales@example.net", threadId: "fixture-thread", mode: "all" });
  await salesService({ action: "invoice", id: lead.id, replyId: "fixture-reply", approved: true, approvedFiles: true,
    contract: fixtureContract, beforeName: "Old.csv", afterName: "New.csv",
    before: "sku,unit_price\nalpha,10", after: "sku,unit_price\nalpha,12" });
  const [order] = sales.salesLead(lead.id).orderHistory;
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const bound = server.address();
  if (!bound || typeof bound === "string") throw new Error("No local dashboard listener.");
  const origin = `http://127.0.0.1:${bound.port}`;
  const response = await fetch(origin + "/api/customer-intake/owner", { method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ action: "invite", leadId: lead.id, orderId: order.orderId }) });
  if (!response.ok) throw new Error("Could not create the fixture invitation.");
  const grant = await response.json();
  console.log("Disposable customer intake pilot is ready.");
  console.log("Fixture buyer inbox:", inboxFile(email));
  console.log("Owner API:", origin + "/api/customer-intake/owner");
  console.log("Grant ID:", grant.id);
  console.log("Open the link in the fixture inbox and enter its code. Press Ctrl+C to remove the fixture home.");
} catch (error) {
  server.close();
  rmSync(home, { recursive: true, force: true });
  throw error;
}
function stop() {
  server.close();
  server.closeAllConnections();
  rmSync(home, { recursive: true, force: true });
  process.exit(0);
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
