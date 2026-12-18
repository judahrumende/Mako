import { it } from "vitest";
import { runBusinessSalesScenario } from "./fixtures/business-sales-scenario.js";

it("gates customer quotes, payments and repeat deliveries", async () => {
  await runBusinessSalesScenario("customer");
}, 30_000);
