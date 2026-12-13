import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import { agentIds } from "../fleet-paths.js";
import { createConfiguredAgent } from "../local-config.js";
import { readFinanceRecords, withFinance } from "../manual-finance.js";

const chief = "chief-of-staff";
const identity = { name: "Fixture", abn: "51824753556", contact: "billing@example.net", gst: "not-registered", approved: true };
const preview = (currency = "USD") => salesService(undefined, undefined, new URLSearchParams({ offer: "audit", currency }));
let home: string;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "supplier-offer-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
});

const configureChief = () => createConfiguredAgent({ id: chief, name: "Chief", instructions: "Review the offer.", openRouterKey: "fixture" });

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("shows a synthetic fleet offer without a Worker, demand, invoice or receipt", async () => {
  await configureChief();
  withFinance(finance => finance.saveBusinessIdentity(identity));
  const offer = await preview();
  expect(offer).toMatchObject({
    status: "local-preview", priceBasis: "hypothesis", billingCurrency: "AUD", sourceCurrency: "USD",
    amountCents: 29900, version: "standard", revision: expect.stringMatching(/^[a-f0-9]{32}$/),
    sample: { label: "Synthetic example", changes: [
      { sku: "001", beforeCents: 1250, afterCents: 1375 },
      { sku: "002", beforeCents: 400, afterCents: null },
      { sku: "004", beforeCents: null, afterCents: 850 },
    ] },
  });
  expect(JSON.stringify(offer)).not.toMatch(/billing@example|51824753556|Fixture/);
  await expect(preview()).resolves.toEqual(offer);
  expect(agentIds()).toEqual([chief]);
  await expect(salesService()).resolves.toMatchObject({ leads: [], orders: [], customers: 0, experiments: [] });
  expect(readFinanceRecords(records => records.receipts(chief))).toEqual([]);
});

it("requires a current billing identity and keeps outstanding trading checks separate from a local preview", async () => {
  await configureChief();
  await expect(preview()).rejects.toThrow(/identity/);
  withFinance(finance => finance.saveBusinessIdentity(identity));
  await expect(preview()).resolves.toMatchObject({
    identityRevision: 1, outstandingChecks: [expect.stringMatching(/external record/), expect.stringMatching(/adviser/)],
  });
  withFinance(finance => finance.saveBusinessIdentity({ ...identity, gst: "registered-taxable" }));
  await expect(preview()).resolves.toMatchObject({ identityRevision: 2, status: "local-preview" });
  await expect(preview("EUR")).rejects.toThrow(/USD or AUD/);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.advanceTimersByTime(180 * 86_400_000);
    await expect(preview()).rejects.toThrow(/identity/);
  } finally {
    vi.useRealTimers();
  }
});

it("does not let a Worker stand in for an unconfigured Chief", async () => {
  await createConfiguredAgent({ id: "worker", name: "Worker", instructions: "Manage my business.", openRouterKey: "fixture" });
  withFinance(finance => finance.saveBusinessIdentity(identity));
  await expect(preview()).rejects.toThrow(/Chief/);
  expect(agentIds()).toEqual(["worker"]);
});
