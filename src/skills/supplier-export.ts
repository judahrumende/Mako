import { compareCatalogs, type CatalogCurrency, type SupplierMapping } from "./catalog-report.js";

export function normalizeExport(csv: string, file: "Old file" | "New file", currency: CatalogCurrency = "USD"): string {
  const [header, ...rows] = csv.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
  if (!/^(?:sku|"sku"),(?:unit_price|"unit_price")$/.test(header)) {
    throw new Error(`${file}: use a two-column CSV with the header sku,unit_price.`);
  }
  const prices = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    const match = row.match(/^(?:"([A-Za-z0-9][A-Za-z0-9._-]{0,79})"|([A-Za-z0-9][A-Za-z0-9._-]{0,79})),(?:"(\d{1,12}(?:\.\d{1,2})?)"|(\d{1,12}(?:\.\d{1,2})?))$/);
    if (!match) throw new Error(`${file}: invalid SKU or ${currency} unit price on CSV row ${index + 2}.`);
    const sku = match[1] ?? match[2];
    const [units, fraction = ""] = (match[3] ?? match[4]).split(".");
    if (prices.has(sku)) throw new Error(`${file}: duplicate SKU on CSV row ${index + 2}.`);
    prices.set(sku, Number(units) * 100 + Number(fraction.padEnd(2, "0")));
  }
  return JSON.stringify(Object.fromEntries(prices));
}

export function normalizeMappedExport(csv: string, file: "Old file" | "New file", currency: CatalogCurrency, mapping: SupplierMapping, rowLimit: number) {
  const [header, ...rows] = csv.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
  if (Buffer.byteLength(csv) > 256 * 1024 || rows.length < 1 || rows.length > rowLimit) throw new Error(`${file}: use 1 to ${rowLimit} rows under 256 KB.`);
  const columns = header.split(",").map(value => /^"[^"]+"$/.test(value) ? value.slice(1, -1) : value);
  const sku = columns.indexOf(mapping.sku), price = columns.indexOf(mapping.price);
  if (columns.length !== 2 || sku === -1 || price === -1 || sku === price) throw new Error(`${file}: the header does not match the approved column mapping.`);
  const normalized = rows.map((row, index) => {
    const cells = row.split(",");
    if (cells.length !== 2) throw new Error(`${file}: unsupported column or delimiter on CSV row ${index + 2}.`);
    return `${cells[sku]},${cells[price]}`;
  });
  return normalizeExport(["sku,unit_price", ...normalized].join("\n"), file, currency);
}

export function compareSupplierExports(before: string, after: string) {
  const { fingerprint, expected } = compareCatalogs(normalizeExport(before, "Old file"), normalizeExport(after, "New file"), "stable");
  return {
    fingerprint,
    format: "sku-unit-price-usd-v1",
    changes: [...expected].map(([sku, change]) => ({ sku, ...change })),
  };
}
