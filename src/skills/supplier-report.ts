import { compareOrderCatalog, type CatalogCurrency, type SupplierContract } from "./catalog-report.js";

function decimal(cents: number | null) {
  if (cents === null) return "";
  const digits = String(cents).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function supplierReport(input: {
  orderId: string; currency: CatalogCurrency; contract?: SupplierContract;
  before: string; after: string; fingerprint: string; artifact: string;
}) {
  const { orderId, currency, contract } = input;
  const result = compareOrderCatalog(input.before, input.after, currency, contract);
  if (result.fingerprint !== input.fingerprint || result.artifact !== input.artifact) {
    throw new Error("Review the supplier report. The prices or results no longer match the approved comparison.");
  }
  const label = currency.toLowerCase();
  const csv = [`sku,old_${label}_unit_price,new_${label}_unit_price,status`];
  const rows = ["SKU | Status | Original | Updated"];
  const counts = { Changed: 0, Added: 0, Removed: 0 };
  for (const [sku, { beforeCents, afterCents }] of result.expected) {
    const status = beforeCents === null ? "Added" : afterCents === null ? "Removed" : "Changed";
    counts[status]++;
    const oldPrice = decimal(beforeCents), newPrice = decimal(afterCents);
    csv.push([sku, oldPrice, newPrice, status].join(","));
    rows.push([sku, status, oldPrice || "Absent", newPrice || "Absent"].join(" | "));
  }
  for (const [sku, cents] of result.unchanged) {
    rows.push(`${sku} | Unchanged | ${decimal(cents)} | ${decimal(cents)}`);
  }
  const matched = counts.Changed + result.unchanged.length;
  const summary = [
    "Archipelago supplier price audit",
    `Order ${orderId}`,
    ...(contract ? [`Supplier: ${contract.supplier}`, `Price unit: ${contract.unit}`] : []),
    `Currency: ${currency}`,
    `Original items: ${matched + counts.Removed}. Updated items: ${matched + counts.Added}.`,
    `${counts.Changed} changed, ${counts.Added} added, ${counts.Removed} removed, ${result.unchanged.length} unchanged`,
    "Matched by exact SKU. Unit prices only. No purchase quantities were verified.",
  ].join("\n");
  return { summary, printable: `${summary}\n\n${rows.join("\n")}`, csv: csv.join("\r\n") };
}
