import { createBusinessSalesFixture } from "./business-sales-fixture.js";
import { connectBusinessTools,recoverBusinessTools } from "./commercial-business-tools-scenario.js";
import { exerciseCustomerOrders } from "./commercial-customer-scenario.js";
import { exerciseCommercialFinance } from "./commercial-finance-scenario.js";
import { exerciseCommercialTeam } from "./commercial-team-scenario.js";

export type BusinessSalesCheckpoint = "connection" | "customer" | "finance" | "team" | "business-tools";

export async function runBusinessSalesScenario(checkpoint: BusinessSalesCheckpoint): Promise<void> {
  const fixture = await createBusinessSalesFixture();
  try {
    await connectBusinessTools(fixture);
    if (checkpoint === "connection") return;
    const customer = await exerciseCustomerOrders(fixture);
    if (checkpoint === "customer") return;
    await exerciseCommercialFinance(fixture, customer);
    if (checkpoint === "finance") return;
    const team = await exerciseCommercialTeam(fixture, customer);
    if (checkpoint === "team") return;
    await recoverBusinessTools(fixture, customer, team);
  } finally {
    await fixture.close();
  }
}
