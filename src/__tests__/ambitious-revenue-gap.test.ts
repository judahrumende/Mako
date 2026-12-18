import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { withFinanceDatabase, withFinance } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { ambitiousRevenueGap } from "../ambitious-revenue-gap.js";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";

it("shows the first-month gap without treating unaccepted receipts as revenue or spending authority", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ambitious-gap-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers({ toFake: ["Date"] });
  const launch = Date.parse("2026-01-01T00:00:00Z");
  vi.setSystemTime(launch);
  try {
    withFinance(finance => {
      finance.saveBudget({ seedCents: 100000, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 });
      finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
    });
    vi.setSystemTime(launch + 5 * 86400000);
    withFinanceDatabase((db, finance) => {
      finance.confirm({ reference: "not-accepted", agent: "chief-of-staff", statementId: "not-accepted", amountCents: 999999, receivedAt: Date.now() });
      finance.confirm({ reference: "accepted", agent: "chief-of-staff", statementId: "accepted", amountCents: 29900, receivedAt: Date.now() });
      growthAccounting(db).accept({ reference: "accepted", customerId: "buyer", kind: "audit", period: null,
        evidence: "Fixture acceptance", acceptedAt: Date.now(), deliveryCostCents: 0, gstCents: 0 });
    });
    const gap = ambitiousRevenueGap();
    expect(gap).toMatchObject({ targetCents: 1000000000, verifiedCents: 29900, remainingCents: 999970100,
      status: "infeasible", forecastCents: null, protectedCashReleasedCents: 0 });
    expect(gap.requiredOrdersAt299).toBe(33444);
    expect(gap.requiredCentsPerDay).toBeGreaterThan(0);
    expect(gap.recommendation).toMatch(/bounded/i);
    vi.setSystemTime(launch + 10 * 86400000);
    withFinanceDatabase((db, finance) => {
      for (let i = 0; i < 10; i++) {
        const reference = `large-${i}`;
        finance.confirm({ reference, agent: "chief-of-staff", statementId: reference,
          amountCents: i === 9 ? 99_970_100 : 100_000_000, receivedAt: Date.now() });
        growthAccounting(db).accept({ reference, customerId: reference, kind: "audit", period: null,
          evidence: "Fixture acceptance", acceptedAt: Date.now(), deliveryCostCents: 0, gstCents: 0 });
      }
    });
    expect(ambitiousRevenueGap()).toMatchObject({ status: "met", verifiedCents: 1_000_000_000,
      remainingCents: 0, protectedCashReleasedCents: 0 });
    withFinance(finance => {
      for (let i = 0; i < 10; i++) finance.reverse(`large-${i}`, "chief-of-staff", "Fixture reversal");
    });
    expect(ambitiousRevenueGap()).toMatchObject({ status: "infeasible", verifiedCents: 29_900,
      protectedCashReleasedCents: 0 });
    vi.setSystemTime(Date.parse("2026-02-02T00:00:00Z"));
    expect(ambitiousRevenueGap()).toMatchObject({ status: "missed", verifiedCents: 29_900,
      requiredCentsPerDay: null, protectedCashReleasedCents: 0 });
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("counts only current permissioned AUD quotes once per organisation without converting them to receipts", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ambitious-pipeline-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const now = Date.now();
  try {
    withSales(db => {
      demandStore(db);
      db.prepare(`INSERT INTO sales_leads (id,organization,sourceUrl,evidence,discoveredAt,stage)
        VALUES ('lead','Fixture','https://example.com','Fixture',?,'qualified')`).run(now - 1000);
      db.prepare(`INSERT INTO demand_experiments
        (id,hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES (1,'Fixture','Fixture','introductions',?,60)`).run(now - 1000);
      for (const [id, currency, expires, amount] of [
        ["old", "AUD", now + 1000, 10000], ["current", "AUD", now + 1000, 29900],
        ["expired", "AUD", now - 1, 80000], ["usd", "USD", now + 1000, 90000],
      ] as const) {
        const sent = id === "old" ? now - 900 : id === "current" ? now - 800 : now - 700;
        db.prepare(`INSERT INTO sales_messages
          (id,leadId,subject,body,state,createdAt,sentAt,account,kind,quoteCurrency)
          VALUES (?,'lead','Quote','Fixture','sent',?,?, 'fixture','quote',?)`).run(id, sent, sent, currency);
        db.prepare(`INSERT INTO sales_response_permissions
          (messageId,recipient,sender,channel,purpose,basis,proof,requestedAt,expiresAt)
          VALUES (?,'buyer@example.com','fixture','email','quote','fixture','fixture',?,?)`).run(id, now - 1000, now + 1000);
        db.prepare(`INSERT INTO demand_quotes (messageId,experimentId,organizationId,amountCents,scope,expiresAt)
          VALUES (?,1,'org',?,'Fixture',?)`).run(id, amount, expires);
      }
    });
    expect(ambitiousRevenueGap(now)).toMatchObject({ pipeline: { offers: 1, quotedCents: 29900 },
      verifiedCents: null, forecastCents: null, protectedCashReleasedCents: 0 });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
