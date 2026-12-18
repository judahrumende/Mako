import { createHash } from "node:crypto";
import { compareCatalogs, compareOrderCatalog, type CatalogCurrency, type SupplierContract } from "./catalog-report.js";
import { checkedChanges, verifyOriginalExports } from "./supplier-accuracy.js";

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
  const { sources, ...comparison } = comparePilotFiles(input);
  return comparison;
}

export function comparePilotFiles(input: Record<string, unknown>) {
  const files = supplierFiles(input);
  return { ...comparePrices(files.before, files.after), sourceDigest: files.sourceDigest };
}

function lines(csv: string, file: string, limit = 1000) {
  const rows = csv.replace(/^\uFEFF/, "").replace(/\r?\n$/, "").split(/\r?\n/);
  if (Buffer.byteLength(csv) > 256 * 1024 || rows.length < 2 || rows.length > limit + 1) {
    throw new Error(`${file} must have 1 to ${limit.toLocaleString("en")} item rows and use no more than 256 KB.`);
  }
  return rows;
}

function fields(row: string) {
  return row.split(",").map(value => /^"[^"]*"$/.test(value) ? value.slice(1, -1) : value);
}

function normalizeExport(csv: string, side: "before" | "after", currency: CatalogCurrency, contract?: SupplierContract) {
  const file = side === "before" ? "Old file" : "New file";
  const [header, ...rows] = lines(csv, file, contract?.rowLimit);
  const columns = fields(header);
  const mapping = contract?.[side];
  const skuColumn = columns.indexOf(mapping?.sku ?? "sku");
  const priceColumn = columns.indexOf(mapping?.price ?? "unit_price");
  const checks = [];
  if (contract) {
    for (const field of ["supplier", "unit", "currency"] as const) {
      const column = columns.indexOf(field);
      if (column === skuColumn || column === priceColumn) continue;
      if (column >= 0) checks.push({ column, field, expected: contract[field] });
    }
    const mapped = [skuColumn, priceColumn, ...checks.map(check => check.column)];
    if (mapped.includes(-1) || columns.length !== mapped.length || new Set(mapped).size !== mapped.length) {
      throw new Error(`${file}: use the approved SKU and price headers, optionally with supplier, unit or currency. Do not repeat columns.`);
    }
  } else if (columns.length !== 2 || skuColumn !== 0 || priceColumn !== 1) {
    throw new Error(`${file}: use a two-column CSV with the header sku,unit_price.`);
  }
  const prices = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    const location = `${file}: CSV row ${index + 2}`;
    const cells = fields(row);
    if (cells.length !== columns.length) throw new Error(`${location}: use ${columns.length} comma-separated fields.`);
    for (const { column, field, expected } of checks) {
      if (cells[column] !== expected) {
        const label = field === "currency" ? `currency (${currency})` : field;
        throw new Error(`${location}: use the agreed ${label} for every item.`);
      }
    }
    const sku = cells[skuColumn];
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(sku)) {
      throw new Error(`${location}: enter a SKU of 1 to 80 letters, digits, dots, underscores or hyphens, starting with a letter or digit.`);
    }
    if (prices.has(sku)) throw new Error(`${file}: duplicate SKU on CSV row ${index + 2}.`);
    const price = cells[priceColumn];
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(price)) {
      throw new Error(`${location}: enter a nonnegative ${currency} unit price with 1 to 12 digits and at most two decimal places, without currency symbols.`);
    }
    const [units, fraction = ""] = price.split(".");
    prices.set(sku, Number(units) * 100 + Number(fraction.padEnd(2, "0")));
  }
  return JSON.stringify(Object.fromEntries(prices));
}

function comparePrices(before: string, after: string) {
  const sources = { before: normalizeExport(before, "before", "USD"), after: normalizeExport(after, "after", "USD") };
  const { fingerprint, expected, artifact } = compareCatalogs(sources.before, sources.after, "stable");
  verifyOriginalExports({ before, after }, fingerprint, "USD", undefined, "stable");
  checkedChanges({ ...sources, currency: "USD", fingerprint, artifact }, "stable");
  return {
    sources,
    fingerprint,
    format: "sku-unit-price-usd-v1",
    changes: [...expected].map(([sku, change]) => ({ sku, ...change })),
  };
}

export function compareSupplierExports(before: string, after: string) {
  const { sources, ...comparison } = comparePrices(before, after);
  return comparison;
}

export function compareOrderExports(files: { before: string; after: string }, currency: CatalogCurrency, contract?: SupplierContract) {
  const before = normalizeExport(files.before, "before", currency, contract);
  const after = normalizeExport(files.after, "after", currency, contract);
  const comparison = compareOrderCatalog(before, after, currency, contract);
  verifyOriginalExports(files, comparison.fingerprint, currency, contract);
  return { before, after, ...comparison };
}

export function validateExport(csv: string, side: "before" | "after", currency: CatalogCurrency, contract?: SupplierContract) {
  normalizeExport(csv, side, currency, contract);
}
