import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { withFinance } from "../manual-finance.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { restartSalesDemandTest } from "../sales.js";
import { catalogueRevision, selectServices } from "../commerce/service-mandate.js";
import { commercialReadiness, confirmCommercialReadiness } from "../commerce/commercial-readiness.js";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import { operationStore } from "../commerce/commercial-store.js";

it("keeps readiness evidence historical and separate from the immutable launch clock", () => {
  const home = mkdtempSync(join(tmpdir(), "commercial-readiness-history-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const now = Date.parse("2028-03-14T12:00:00.000Z");
  const financeFile = join(home, "manual-finance.db");
  const movedFinanceFile = join(home, "manual-finance.saved.db");
  try {
    withFinance(finance => {
      finance.saveBusinessIdentity({ name: "Fixture", abn: "51824753556", contact: "seller@example.invalid", gst: "not-registered", approved: true });
      finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
    });
    privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "fixture", clientSecret: "fixture", accessToken: "fixture",
      refreshToken: "fixture", expiresAt: now + 3_600_000, email: "seller@example.invalid" }));
    selectServices(["csv-cleanup"], 0, catalogueRevision, true);
    restartSalesDemandTest({ hypothesis: "Fixture CSV cleanup", channel: "introductions", serviceOnly: true, approved: true });

    const configured = commercialReadiness(now);
    expect(configured.items.map(item => item.status)).toEqual(["configured", "configured", "configured", "configured"]);
    for (const item of configured.items) confirmCommercialReadiness(item.id, `Fixture evidence for ${item.id}`, true, now, item.binding);
    expect(commercialReadiness(now).items.every(item => item.status === "verified")).toBe(true);
    expect(commercialLaunchClock(now).launch).toBeNull();

    withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "987654321" }));
    const changed = commercialReadiness(now);
    expect(changed.items.find(item => item.id === "receiving")).toMatchObject({ status: "configured", evidence: null });
    expect(changed.items.filter(item => item.id !== "receiving").every(item => item.status === "verified")).toBe(true);
    expect(operationStore(false, db => db.prepare("SELECT COUNT(*) AS count FROM commercial_readiness").get())).toEqual({ count: 4 });

    withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" }));
    expect(commercialReadiness(now).items.find(item => item.id === "receiving")).toMatchObject({
      status: "verified", evidence: { source: "Fixture evidence for receiving", observedAt: now, expiresAt: now + 7 * 86_400_000 },
    });
    expect(commercialReadiness(now + 7 * 86_400_000).items.every(item => item.status === "configured")).toBe(true);
    expect(commercialLaunchClock(now + 7 * 86_400_000).launch).toBeNull();

    renameSync(financeFile, movedFinanceFile);
    mkdirSync(financeFile);
    expect(commercialReadiness(now).items.every(item => item.status === "unknown")).toBe(true);
  } finally {
    rmSync(financeFile, { recursive: true, force: true });
    if (existsSync(movedFinanceFile)) renameSync(movedFinanceFile, financeFile);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
