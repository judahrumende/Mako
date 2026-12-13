import { agentDirectory, loadAgent } from "./local-config.js";
import { readFinanceDatabase } from "./manual-finance.js";
import { offeredAgreement } from "./sales-agreement.js";
import type { CatalogCurrency } from "./skills/catalog-report.js";
import { compareOrderExports } from "./skills/supplier-export.js";
import { readTradingIdentity } from "./trading-identity.js";

export function supplierAuditOffer(sourceCurrency: CatalogCurrency) {
  try {
    loadAgent(agentDirectory("chief-of-staff"));
  } catch {
    throw new Error("Check the Chief of Staff configuration before preparing the offer.");
  }
  const identity = readFinanceDatabase(readTradingIdentity);
  if (!identity?.billing) throw new Error("Confirm the business identity and resolve billing conflicts before preparing the offer.");
  const version = "standard";
  const agreement = offeredAgreement({ offer: "audit", period: null }, sourceCurrency, version);
  const { expected } = compareOrderExports({
    before: "sku,unit_price\n001,12.50\n002,4.00\n003,5.00",
    after: "sku,unit_price\n001,13.75\n003,5.00\n004,8.50",
  }, sourceCurrency);
  return {
    status: "local-preview", priceBasis: "hypothesis", billingCurrency: "AUD", sourceCurrency, version,
    identityRevision: identity.revision, outstandingChecks: identity.unresolved,
    ...agreement,
    sample: { label: "Synthetic example", changes: [...expected].map(([sku, change]) => ({ sku, ...change })) },
  };
}
