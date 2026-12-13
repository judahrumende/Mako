import type { SupplierContract } from "../../skills/catalog-report.js";

export const fixtureContract: SupplierContract = {
  version: 2, supplier: "Fixture supplier", unit: "each", currency: "USD", rowLimit: 1000,
  before: { sku: "sku", price: "unit_price" },
  after: { sku: "sku", price: "unit_price" },
};
