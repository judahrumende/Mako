import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { growthService, growthSnapshot } from "../commerce/growth-service.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";

it("blocks a dedicated Business allocation without verified funded demand", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-business-allocation-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
    expect(growthSnapshot().businessAllocation.eligible).toBe(false);
    expect(() => growthService({ action: "allocate-business", approved: true })).toThrow(/evidence|funded|eligible/i);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
