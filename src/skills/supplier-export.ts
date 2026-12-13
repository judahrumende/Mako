import { createHash } from "node:crypto";
import { compareCatalogs, compareOrderCatalog, type CatalogCurrency, type SupplierContract, type SupplierMapping } from "./catalog-report.js";

export function supplierFiles(input: Record<string, unknown>) {
  function document(side: "before" | "after", label: string) {
    const name = input[`${side}Name`];
    if (typeof name !== "string" || name.length > 128 || !/^[a-z0-9][a-z0-9 _()-]*\.csv$/i.test(name)) {
      throw new Error(`${label}: use a name like prices.csv with letters, numbers, spaces, underscores, parentheses or hyphens. Start with a letter or number and use at most 128 characters.`);
    }
    const text = input[side];
    if (typeof text !== "string" || Buffer.byteLength(text) > 256 * 1024) throw new Error(`${label}: choose a CSV no larger than 256 KB.`);
    if (text.includes("\uFFFD") || /[\uD800-\uDFFF]/u.test(text)) throw new Error(`${label}: save the CSV as UTF-8.`);
    return { name, text };
  }
  const before = document("before", "Old file");
  const after = document("after", "New file");
  const sourceDigest = createHash("sha256").update(JSON.stringify([before, after])).digest("hex");
  return { before: before.text, after: after.text, sourceDigest };
}

type SupplierSource = { sourceDigest?: string | null };

export function sameSupplierSource(saved: SupplierSource, candidate: SupplierSource) {
  if (!saved.sourceDigest) {
    throw new Error("The original CSV files cannot be verified. Review the saved record and buyer approval before retrying.");
  }
  return saved.sourceDigest === candidate.sourceDigest;
}

export function compareWorkFiles(input: Record<string, unknown>) {
  const { before, after, sourceDigest } = supplierFiles(input);
  return { ...compareSupplierExports(before, after), sourceDigest };
}

function lines(csv: string, file: string, limit = 1000) {
  const rows = csv.replace(/^\uFEFF/, "").replace(/\r?\n$/, "").split(/\r?\n/);
  if (Buffer.byteLength(csv) > 256 * 1024 || rows.length < 2 || rows.length > limit + 1) {
    throw new Error(`${file} must have 1 to ${limit.toLocaleString("en")} item rows and use no more than 256 KB.`);
  }
  return rows;
}

export function normalizeExport(csv: string, file: "Old file" | "New file", currency: CatalogCurrency = "USD"): string {
  const [header, ...rows] = lines(csv, file);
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
  const [header, ...rows] = lines(csv, file, rowLimit);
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

export function compareOrderExports(files: { before: string; after: string }, currency: CatalogCurrency, contract?: SupplierContract) {
  const before = contract ? normalizeMappedExport(files.before, "Old file", currency, contract.before, contract.rowLimit)
    : normalizeExport(files.before, "Old file", currency);
  const after = contract ? normalizeMappedExport(files.after, "New file", currency, contract.after, contract.rowLimit)
    : normalizeExport(files.after, "New file", currency);
  return { before, after, ...compareOrderCatalog(before, after, currency, contract) };
}
