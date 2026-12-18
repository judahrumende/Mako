import { it } from "vitest";
import { runBusinessSalesScenario } from "./fixtures/business-sales-scenario.js";

it("limits funded Worker approvals and preserves reversal authority", async () => {
  await runBusinessSalesScenario("team");
}, 30_000);
