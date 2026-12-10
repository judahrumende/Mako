import { connectBraveSearch } from "../integrations/brave-search.js";
import { sharedBraveConnection } from "../sales.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { mailStatus } from "../sales-mail.js";
import { withSalesLock } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";

export async function connectorService(payload?: unknown) {
  if (payload === undefined) return {
    brave: sharedBraveConnection(),
    business: { configured: businessSalesStatus().connected },
    gmail: { configured: mailStatus().connected },
  };
  if (!payload || typeof payload !== "object" || !("action" in payload) || payload.action !== "connect-brave") {
    throw new Error("Choose a connector action.");
  }
  const key = "key" in payload ? payload.key : undefined;
  const approved = "approved" in payload ? payload.approved : undefined;
  const result = await withSalesLock(fleetDirectory(), async lease => {
    const { attempt, keptPrior } = await connectBraveSearch(lease, key, approved);
    return { brave: sharedBraveConnection(), attempt, keptPrior };
  });
  if (!result) throw new Error("Wait for the current connection or sales action to finish.");
  return result;
}
