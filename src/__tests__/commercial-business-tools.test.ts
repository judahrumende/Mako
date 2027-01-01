import { expect, it } from "vitest";
import { runBusinessSalesScenario } from "./fixtures/business-sales-scenario.js";

it("requires an approved allowance before provisioning business tools", async () => {
  await runBusinessSalesScenario("connection");
}, 30_000);

it("recovers uncertain inbox operations without duplicating charges", async () => {
  const realDate = Date;
  await runBusinessSalesScenario("business-tools");
  expect(Date).toBe(realDate);
}, 30_000);
