import { it } from "vitest";
import { runBusinessSalesScenario } from "./fixtures/business-sales-scenario.js";

it("records accepted delivery and reconciles direct costs", async () => {
  await runBusinessSalesScenario("finance");
}, 30_000);
