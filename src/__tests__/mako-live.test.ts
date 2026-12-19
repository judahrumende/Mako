import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDashboardServer } from "../dashboard/server.js";

afterEach(() => vi.unstubAllEnvs());
it("serves an empty, private USD portfolio without creating a business payment", async () => {
  const home = mkdtempSync(join(tmpdir(), "mako-live-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No server");
  const origin = "http://127.0.0.1:" + address.port;
  try {
    const response = await fetch(origin + "/api/mako-live");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ orders: [], businesses: ["Main business"], unavailable: [] });
    expect((await fetch(origin + "/finance/live")).status).toBe(200);
    expect((await fetch(origin + "/api/mako-live", { method: "POST" })).status).toBe(403);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  }
});

import { recordVerifiedCustomerPayment } from "../commerce/customer-payment-ledger.js";
import { commercialPilot } from "../commercial-pilot.js";
import { openPilotLedger } from "../commercial-pilot-storage.js";
import { compareSupplierExports } from "../skills/supplier-export.js";

it("counts reconciled USD once, hides identities, and corrects refunds without exposing manual duplicates", async () => {
  const home = mkdtempSync(join(tmpdir(), "mako-live-ledger-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No server");
  const url = "http://127.0.0.1:" + address.port + "/api/mako-live";
  const db = openPilotLedger();
  try {
    const pilot = commercialPilot(db);
    pilot.open({ id:"manual", buyer:"Private buyer", mappingId:"supplier", source:"Private intro",
      scope:"Compare", kind:"audit", rail:"bank", priceCents:10000, maxCostCents:0 },
      compareSupplierExports("sku,unit_price\nX,1", "sku,unit_price\nX,2"));
    pilot.record("manual", {kind:"invoice",ref:"PRIVATE-ORDER"});
    pilot.record("manual", {kind:"payment",ref:"bank:PRIVATE-PAY",cents:10000,receipt:{
      currency:"USD",mode:"live",rail:"bank",invoiceRef:"PRIVATE-ORDER",
      receivedOn:new Date().toISOString().slice(0,10)}});
    const terms = {reference:"PRIVATE-ORDER",business:"North",cohort:"one",
      sellerAbn:"51824753556",currency:"USD" as const,amountCents:10000};
    const observation = {terms,source:{reference:terms.reference,sellerAbn:terms.sellerAbn,
      currency:terms.currency,amountCents:terms.amountCents},paymentId:"PRIVATE-PAY",
      eventId:"first",revision:1,paidAt:Date.now()-1000,mode:"live" as const,independent:true,
      state:"settled" as const,capturedCents:10000,refundedCents:0,reversedCents:0,feeCents:300,
      location:{city:"Sydney",longitude:151.2,latitude:-33.9,authorization:"private-authorisation"}};
    const legacy = await (await fetch(url)).json();
    expect(legacy.orders).toHaveLength(1);
    expect(legacy.orders[0]).toMatchObject({cents:10000,refunds:0,place:null});
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({...observation,
      independent:false})},"first");
    expect((await (await fetch(url)).json()).orders).toHaveLength(0);
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({...observation,
      eventId:"confirmed",revision:2})},"confirmed");
    const first = await (await fetch(url)).json();
    expect(first.orders).toHaveLength(1);
    expect(first.orders[0]).toMatchObject({business:"North",cents:10000,refunds:0,place:["Sydney",151.2,-33.9]});
    expect(JSON.stringify(first)).not.toMatch(/PRIVATE|51824753556|private-authorisation/);
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({...observation,
      eventId:"refund",revision:3,state:"refunded",refundedCents:2500})},"refund");
    const corrected = await (await fetch(url)).json();
    expect(corrected.orders).toHaveLength(1);
    expect(corrected.orders[0]).toMatchObject({cents:10000,refunds:2500});
    expect(corrected.orders[0].key).toBe(first.orders[0].key);
  } finally {
    db.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(home,{recursive:true,force:true});
  }
});
