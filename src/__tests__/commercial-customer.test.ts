import { expect, it } from "vitest";
import { runBusinessSalesScenario } from "./fixtures/business-sales-scenario.js";
import { currentUtcMonthWindow } from "./fixtures/commercial-customer-scenario.js";

it("computes the current and previous UTC month across year boundaries", () => {
  expect(currentUtcMonthWindow(new Date("2027-01-01T00:00:00.000Z"))).toEqual({
    currentUtcDate: "2027-01-01",
    monitoringMonth: "2027-01",
    previousMonitoringMonth: "2026-12",
  });
  expect(currentUtcMonthWindow(new Date("2027-12-31T23:59:59.999Z"))).toEqual({
    currentUtcDate: "2027-12-31",
    monitoringMonth: "2027-12",
    previousMonitoringMonth: "2027-11",
  });
});

it("gates customer quotes, payments and repeat deliveries", async () => {
  await runBusinessSalesScenario("customer");
}, 30_000);
