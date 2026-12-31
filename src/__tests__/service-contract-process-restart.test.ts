import { afterEach, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { withFinance } from "../manual-finance.js";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withSales } from "../sales-store.js";
import { serviceQuote, serviceQuoteSchema } from "../commerce/service-quotes.js";
import { selectServices, catalogueRevision } from "../commerce/service-mandate.js";
import { issueServiceOrder, confirmServicePayment, fulfilServiceOrders, serviceOrders, serviceInvoice, previewServiceOrder } from "../commerce/service-orders.js";
import { decideOperation } from "../commerce/commercial-mandate.js";
import { demandStore } from "../sales-demand.js";

const buyerOrigin = "https://buyer.example.invalid";
const homes: string[] = [];
const childSource = `
  import { createDashboardServer } from "./src/dashboard/server.ts";
  import { startDeliveryServer } from "./src/dashboard/service-delivery.ts";
  const server = createDashboardServer();
  const buyer = startDeliveryServer(server, 0);
  server.listen(0, "127.0.0.1", () => setTimeout(() => {
    const owner = server.address();
    const delivery = buyer?.address();
    if (!owner || typeof owner === "string" || !delivery || typeof delivery === "string") process.exit(2);
    process.stdout.write(JSON.stringify({ owner: "http://127.0.0.1:" + owner.port,
      delivery: "http://127.0.0.1:" + delivery.port }) + "\\n");
  }, 20));
`;

async function startProcess(home: string): Promise<{ child: ChildProcess; owner: string; delivery: string }> {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childSource], {
    cwd: process.cwd(),
    env: { ...process.env, ARCHIPELAGO_HOME: home, ARCHIPELAGO_DELIVERY_ORIGIN: buyerOrigin,
      ARCHIPELAGO_PORTFOLIO_ORIGIN: "", ARCHIPELAGO_FIXTURE_URL: "", ARCHIPELAGO_ALLOW_PAID: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const ready = await new Promise<{ owner: string; delivery: string }>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Production route process did not become ready: " + output)), 15_000);
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      const line = output.split("\n").find(value => value.startsWith("{"));
      if (!line) return;
      try {
        const value = JSON.parse(line) as { owner: string; delivery: string };
        clearTimeout(timeout);
        resolve(value);
      } catch { /* Wait for the complete line. */ }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", chunk => { output += chunk.toString(); });
    child.once("error", error => { clearTimeout(timeout); reject(error); });
    child.once("exit", code => { clearTimeout(timeout); reject(new Error("Route process exited before ready: " + code + " " + output)); });
  });
  return { child, ...ready };
}

async function stopProcess(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => { child.once("exit", () => resolve()); child.kill("SIGTERM"); });
}

function acceptedOrder(index: number) {
  const leadId = "restart-buyer-" + index;
  const messageId = "restart-sent-" + index;
  const replyId = "restart-reply-" + index;
  const offer = serviceQuote("csv-cleanup", Date.now() + 60_000);
  withSales(db => {
    const now = Date.now();
    db.prepare(`INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt)
      VALUES(?,?,?,?,?,'qualified',?,?)`).run(leadId, "Fixture buyer " + index, "https://buyer.example.invalid/" + index,
        "Fixture request", now - 3_000, leadId + "@example.invalid", now - 2_000);
    db.prepare("INSERT INTO demand_parallel_leads VALUES(?,2)").run(leadId);
    db.prepare(`INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt,kind)
      VALUES(?,?,?,?,'sent',?,?,'quote')`).run(messageId, leadId, "CSV cleanup quote", offer.body, now - 1_500, now - 1_000);
    db.prepare("INSERT INTO service_quotes(messageId,experimentId,serviceId,priceCents,expiresAt) VALUES(?,2,'csv-cleanup',?,?)")
      .run(messageId, offer.priceCents, Date.now() + 60_000);
    db.prepare(`INSERT INTO sales_replies(id,leadId,"from",text,receivedAt) VALUES(?,?,?,?,?)`)
      .run(replyId, leadId, leadId + "@example.invalid", offer.body.split("\n").find(line => line.startsWith("I accept csv-cleanup AUD $49.00")), Date.now());
  });
  return issueServiceOrder({ leadId, replyId, experimentId: 2, serviceId: "csv-cleanup",
    input: "city,count\nPerth,2\nPerth,2\nSydney,3", approved: true, inputApproved: true });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

it("reopens accepted service pins in a fresh process and holds missing or mismatched artifacts at Owner and Buyer routes", async () => {
  const home = mkdtempSync(join(tmpdir(), "mako-service-contract-restart-"));
  homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_DELIVERY_ORIGIN", buyerOrigin);
  selectServices(["csv-cleanup"], 0, catalogueRevision, true);
  const agentDir = await createConfiguredAgent({ id: "chief-of-staff", name: "Fixture Chief", instructions: "Review fixture service work.", openRouterKey: "fixture" });
  const agentFile = join(agentDir, "agent.json");
  writeFileSync(agentFile, JSON.stringify({ ...JSON.parse(readFileSync(agentFile, "utf8")), providerChain: ["chatgpt", "openai"], unattended: false }));
  setUnattended(agentDir, { monthlyLimitNanos: 100_000_000, maxRequestNanos: 2_000_000 });
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
  withFinance(finance => {
    finance.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" });
    finance.saveBusinessIdentity({ name: "Fixture", abn: "51824753556", contact: "seller@example.invalid", gst: "not-registered", approved: true });
    finance.saveBudget({ seedCents: 10_000, reserveCents: 1_000, reinvestPercent: 50, minimumReturnPercent: 200 });
  });
  decideOperation(true, 0, true);
  withSales(db => {
    demandStore(db);
    serviceQuoteSchema(db);
    db.prepare(`INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId)
      VALUES(2,'restart fixture','AU','inbound',?,60,1,'csv-cleanup')`).run(Date.now() - 10_000);
  });
  const mismatched = acceptedOrder(1);
  const missing = acceptedOrder(2);
  const settlementDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Australia/Sydney" }).format(Date.now());
  for (const order of [mismatched, missing]) {
    expect(confirmServicePayment({ reference: order.reference, statementId: "fixture-" + order.reference,
      amountAud: "49.00", date: settlementDate, approved: true })).toMatchObject({ paid: true, ready: false });
  }
  expect(fulfilServiceOrders()).toBe(2);
  const original = serviceOrders();
  expect(original).toHaveLength(2);
  const generationEvidence=original.map(order=>({reference:order.reference,generation:order.generation!}));
  expect(generationEvidence.map(row=>row.generation)).toEqual(expect.arrayContaining([
    expect.objectContaining({jobId:expect.any(String),state:"verified",attemptCount:1,
      contractHash:expect.any(String),acceptedInputHash:expect.any(String),artifactChecksum:expect.any(String),
      attempts:[expect.objectContaining({number:1,state:"verified",artifactChecksum:expect.any(String)})]}),
    expect.objectContaining({jobId:expect.any(String),state:"verified",attemptCount:1,
      contractHash:expect.any(String),acceptedInputHash:expect.any(String),artifactChecksum:expect.any(String),
      attempts:[expect.objectContaining({number:1,state:"verified",artifactChecksum:expect.any(String)})]}),
  ]));
  const evidence = withSales(db => db.prepare(`SELECT reference,contractHash,output,checksum FROM service_orders ORDER BY reference`).all() as
    Array<{ reference: string; contractHash: string; output: string; checksum: string }>);
  expect(evidence).toHaveLength(2);
  for (const row of evidence) {
    expect(row.contractHash).toMatch(/^[a-f0-9]{64}$/);
    expect(row.checksum).toBe(createHash("sha256").update(row.output).digest("hex"));
    expect(previewServiceOrder(serviceInvoice(row.reference).token).content).toBe((JSON.parse(row.output) as { content: string }).content);
  }

  const first = await startProcess(home);
  try {
    const ownerStatusResponse=await fetch(first.owner+"/api/commercial-operation/services");
    expect(ownerStatusResponse.status).toBe(200);
    const ownerStatus=await ownerStatusResponse.json() as {orders:Array<{reference:string;generation:unknown}>};
    expect(ownerStatus.orders.map(order=>[order.reference,order.generation]))
      .toEqual(generationEvidence.map(row=>[row.reference,row.generation]));
    const buyerStatuses=await Promise.all(evidence.map(async row=>{
      const response=await fetch(first.delivery+"/order/status",{
        method:"POST",headers:{"content-type":"application/json",origin:buyerOrigin},
        body:JSON.stringify({token:serviceInvoice(row.reference).token}),
      });
      return {status:response.status,body:await response.json() as {generation:{jobId:string;state:string;contractHash:string;artifactChecksum:string}}};
    }));
    expect(buyerStatuses.map(value=>value.status)).toEqual([200,200]);
    expect(buyerStatuses.map(value=>value.body.generation.jobId).sort())
      .toEqual(generationEvidence.map(row=>row.generation!.jobId).sort());
    expect(buyerStatuses.map(value=>value.body.generation.contractHash).sort())
      .toEqual(generationEvidence.map(row=>row.generation!.contractHash).sort());
    expect(buyerStatuses.map(value=>value.body.generation.artifactChecksum).sort())
      .toEqual(generationEvidence.map(row=>row.generation!.artifactChecksum).sort());
    const ownerFiles = await Promise.all(evidence.map(async row => {
      const response = await fetch(first.owner + "/api/commercial-operation/service-file", {
        method: "POST", headers: { "content-type": "application/json", origin: first.owner },
        body: JSON.stringify({ token: serviceInvoice(row.reference).token }),
      });
      return { status: response.status, text: await response.text() };
    }));
    expect(ownerFiles.map(file => file.status)).toEqual([200, 200]);
    expect(ownerFiles.map(file => file.text).sort())
      .toEqual(evidence.map(row => (JSON.parse(row.output) as { content: string }).content).sort());
    const buyerFiles = await Promise.all(evidence.map(async row => {
      const response = await fetch(first.delivery + "/download", {
        method: "POST", headers: { "content-type": "application/json", origin: buyerOrigin },
        body: JSON.stringify({ token: serviceInvoice(row.reference).token }),
      });
      return { status: response.status, text: await response.text() };
    }));
    expect(buyerFiles.map(file => file.status)).toEqual([200, 200]);
    expect(buyerFiles.map(file => file.text).sort())
      .toEqual(evidence.map(row => (JSON.parse(row.output) as { content: string }).content).sort());
  } finally { await stopProcess(first.child); }

  // Damage only disposable artifact fixture bytes; accepted terms, identity,
  // payment records, and authority are not altered or repaired. Hold the
  // missing artifact for review so normal startup recovery cannot regenerate
  // it before the route checks the failed persisted outcome.
  withSales(db => {
    db.prepare("UPDATE service_orders SET output=? WHERE reference=?").run("{\"corrupt\":true}", mismatched.reference);
    db.prepare("UPDATE service_orders SET output=NULL,review=1 WHERE reference=?").run(missing.reference);
  });
  const restarted = await startProcess(home);
  try {
    const readStored = withSales(db => db.prepare(`SELECT reference,contractHash,checksum,output FROM service_orders ORDER BY reference`).all() as
      Array<{ reference: string; contractHash: string; checksum: string; output: string | null }>);
    expect(readStored.map(row => [row.reference, row.contractHash, row.checksum]))
      .toEqual(evidence.map(row => [row.reference, row.contractHash, row.checksum]));
    expect(serviceOrders().map(order=>({reference:order.reference,generation:order.generation})))
      .toEqual(generationEvidence);
    expect(readStored.find(row => row.reference === mismatched.reference)?.output).toBe("{\"corrupt\":true}");
    expect(readStored.find(row => row.reference === missing.reference)?.output).toBeNull();
    for (const row of evidence) {
      const token = serviceInvoice(row.reference).token;
      const owner = await fetch(restarted.owner + "/api/commercial-operation/service-file", {
        method: "POST", headers: { "content-type": "application/json", origin: restarted.owner }, body: JSON.stringify({ token }),
      });
      expect(owner.status).toBe(409);
      const buyer = await fetch(restarted.delivery + "/download", {
        method: "POST", headers: { "content-type": "application/json", origin: buyerOrigin }, body: JSON.stringify({ token }),
      });
      expect(buyer.status).toBe(404);
    }
    expect(serviceOrders().map(order => [order.reference, order.paid, order.downloadAttempts]).sort())
      .toEqual(evidence.map(row => [row.reference, true, 1]).sort());
  } finally { await stopProcess(restarted.child); }
});
