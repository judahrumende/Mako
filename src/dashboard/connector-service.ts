import { connectBraveSearch } from "../integrations/brave-search.js";
import { sharedBraveConnection } from "../sales.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { beginMailSignIn, checkMailConnection, sharedMailConnection } from "../sales-mail.js";
import { withSalesLock } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { saveResearchAllowance } from "../state/conversation-research.js";

export async function connectorService(payload?: unknown, origin?: string) {
  if (payload === undefined) return {
    brave: sharedBraveConnection(),
    business: { configured: businessSalesStatus().connected },
    gmail: sharedMailConnection(),
  };
  if (!payload || typeof payload !== "object" || !("action" in payload)) {
    throw new Error("Choose a connector action.");
  }
  if (payload.action === "save-research") {
    saveResearchAllowance("enabled" in payload ? payload.enabled : undefined, "dailyLimit" in payload ? payload.dailyLimit : undefined);
    return { brave: sharedBraveConnection() };
  }
  if (payload.action === "connect-gmail" || payload.action === "check-gmail") {
    const result = await withSalesLock(fleetDirectory(), async () => {
      if (payload.action === "check-gmail") return { gmail: await checkMailConnection() };
      const clientId = "clientId" in payload ? payload.clientId : undefined;
      const clientSecret = "clientSecret" in payload ? payload.clientSecret : undefined;
      const destination = "destination" in payload ? payload.destination : undefined;
      if (!origin || (destination !== "setup" && destination !== "sales") ||
          typeof clientId !== "string" || clientId.length > 512 ||
          typeof clientSecret !== "string" || clientSecret.length > 512) {
        throw new Error("Enter your Google desktop client ID and secret.");
      }
      return { url: beginMailSignIn(origin, clientId.trim(), clientSecret.trim(), destination) };
    });
    if (!result) throw new Error("Wait for the current connection or sales action to finish.");
    return result;
  }
  if (payload.action !== "connect-brave") throw new Error("Choose a connector action.");
  const key = "key" in payload ? payload.key : undefined;
  const approved = "approved" in payload ? payload.approved : undefined;
  const result = await withSalesLock(fleetDirectory(), async lease => {
    const { attempt, keptPrior } = await connectBraveSearch(lease, key, approved);
    return { brave: sharedBraveConnection(), attempt, keptPrior };
  });
  if (!result) throw new Error("Wait for the current connection or sales action to finish.");
  return result;
}
