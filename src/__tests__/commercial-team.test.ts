import { expect, it } from "vitest";
import { runBusinessSalesScenario } from "./fixtures/business-sales-scenario.js";

it("limits funded Worker approvals and preserves reversal authority", async () => {
  const realDate = Date;
  await runBusinessSalesScenario("team");
  expect(Date).toBe(realDate);
}, 30_000);
