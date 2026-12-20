import { it } from "vitest";
import { runBusinessSalesScenario } from "./fixtures/business-sales-scenario.js";

it("requires an approved allowance before provisioning business tools", async () => {
  await runBusinessSalesScenario("connection");
}, 30_000);

it("recovers uncertain inbox operations without duplicating charges", async () => {
  await runBusinessSalesScenario("business-tools");
}, 30_000);
