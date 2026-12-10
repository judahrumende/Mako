import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createDashboardServer } from "../src/dashboard/server.ts";
import { createConfiguredAgent } from "../src/local-config.ts";
import { withFinance } from "../src/manual-finance.ts";
import { addSalesLead, qualifySalesLead, recordSalesReply } from "../src/sales.ts";
import { normalizeMappedExport } from "../src/skills/supplier-export.ts";
import { compareOrderCatalog } from "../src/skills/catalog-report.ts";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-growth-perf-"));
process.env.ARCHIPELAGO_HOME = home;
process.env.ARCHIPELAGO_ALLOW_PAID = "0";
process.env.ARCHIPELAGO_FIXTURE_URL = "http://127.0.0.1:1";
delete process.env.ARCHIPELAGO_ONLINEPAY_LIVE;
const actualFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "127.0.0.1") throw new Error("Performance fixture permits only loopback requests.");
  return actualFetch(input, init);
};
const server = createDashboardServer();
const stat = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return { medianMs: +((sorted[9] + sorted[10]) / 2).toFixed(2), p95Ms: +sorted[18].toFixed(2),
    rangeMs: [+sorted[0].toFixed(2), +sorted.at(-1).toFixed(2)] };
};
try {
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Fixture.", openRouterKey: "fixture-model" });
  withFinance(finance => {
    finance.saveBank({ name: "Fixture Business", bsb: "123456", accountNumber: "123456789" });
    finance.saveBusinessIdentity({ name: "Fixture Business", abn: "51824753556", contact: "fixture@example.net",
      gst: "not-registered", approved: true });
    finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = async body => {
    const response = await fetch(`${origin}/api/sales`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  for (let i = 0; i < 100; i++) {
    const email = `buyer@fixture${i}.example`;
    const { lead } = addSalesLead({ organization: `Fixture ${i}`, sourceUrl: `https://fixture${i}.example`, evidence: "Fixture research." });
    qualifySalesLead(lead.id, email, "Fixture requested the quote.");
    recordSalesReply(lead.id, { id: `reply-${i}`, from: email, text: "Fixture accepts scope and price.", receivedAt: Date.now() });
    const order = await post({ action: "invoice", id: lead.id, replyId: `reply-${i}`, approved: true, approvedFiles: true,
      before: "sku,unit_price\nABC,1.00", after: "sku,unit_price\nABC,2.00" });
    assert.equal(order.state, "awaiting_payment");
  }
  for (const count of [100, 1000]) {
    if (count === 1000) for (let i = 100; i < 1000; i++) {
      addSalesLead({ organization: `Fixture ${i}`, sourceUrl: `https://fixture${i}.example`, evidence: "Fixture research." });
    }
    for (const route of ["/api/sales", "/api/growth", "/api/sales/attention"]) {
      const elapsed = [];
      for (let i = -3; i < 20; i++) {
        const start = performance.now();
        const response = await fetch(origin + route);
        assert.equal(response.status, 200);
        const result = await response.json();
        if (route === "/api/sales") {
          assert.equal(result.summary.total, count);
          assert.equal(result.leads.length, 100);
          assert.equal(result.orders.length, 100);
        } else if (route === "/api/growth") {
          assert.equal(result.orders.length, 100);
          assert.equal(result.acceptedCents, 0);
        } else assert.equal(result.growth.customers, 0);
        if (i >= 0) elapsed.push(performance.now() - start);
      }
      console.log(JSON.stringify({ organizations: count, orders: 100, route, requests: elapsed.length, errors: 0, ...stat(elapsed) }));
    }
  }
  const contract = { version: 2, supplier: "Fixture", unit: "each", currency: "AUD",
    rowLimit: 1000, before: { sku: "code", price: "price" }, after: { sku: "code", price: "price" } };
  const before = "code,price\n" + Array.from({ length: 1000 }, (_, i) => `SKU-${i},10.00`).join("\n");
  const after = "price,code\n" + Array.from({ length: 1000 }, (_, i) => `12.50,SKU-${i}`).join("\n");
  const elapsed = [];
  for (let i = -3; i < 20; i++) {
    const start = performance.now();
    const report = compareOrderCatalog(normalizeMappedExport(before, "Old file", "AUD", contract.before, 1000),
      normalizeMappedExport(after, "New file", "AUD", contract.after, 1000), "AUD", contract);
    assert.equal(report.expected.size, 1000);
    assert.equal(report.expected.get("SKU-999").afterCents, 1250);
    if (i >= 0) elapsed.push(performance.now() - start);
  }
  console.log(JSON.stringify({ comparisonRows: 1000, runs: elapsed.length, errors: 0, ...stat(elapsed) }));
} finally {
  await new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  fs.rmSync(home, { recursive: true, force: true });
}
