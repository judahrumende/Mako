import { createHash } from "node:crypto";

const beforeFile = "catalog-before.json";
const afterFile = "catalog-after.json";
export const catalogReportFile = "supplier-price-changes.json";
export const catalogInputs = [beforeFile, afterFile];
export type CatalogCurrency = "USD" | "AUD";
export type SupplierMapping = { sku: string; price: string };
export type SupplierContract = {
  version: 2; supplier: string; unit: string; currency: CatalogCurrency;
  before: SupplierMapping; after: SupplierMapping; rowLimit: number;
};

export function supplierContract(value: unknown): SupplierContract | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Confirm the supplier comparison contract.");
  const fields = Object.fromEntries(Object.entries(value));
  const label = (input: unknown, name: string) => {
    if (typeof input !== "string" || !input.trim() || input.trim().length > 120 || /[\x00-\x1f\x7f]/.test(input)) {
      throw new Error(`Enter the agreed ${name}.`);
    }
    return input.trim();
  };
  const mapping = (input: unknown) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Confirm the two price-list columns.");
    const columns = Object.fromEntries(Object.entries(input));
    const sku = label(columns.sku, "SKU column"), price = label(columns.price, "price column");
    if (sku === price || /[",]/.test(sku + price)) throw new Error("Use two distinct simple column names.");
    return { sku, price };
  };
  if (fields.version !== 2 || !Number.isSafeInteger(fields.rowLimit) || typeof fields.rowLimit !== "number" ||
      fields.rowLimit < 1 || fields.rowLimit > 1000 || fields.currency === undefined) throw new Error("Choose a supported versioned comparison scope.");
  return { version: 2, supplier: label(fields.supplier, "supplier"), unit: label(fields.unit, "price unit"),
    currency: catalogCurrency(fields.currency), before: mapping(fields.before), after: mapping(fields.after), rowLimit: fields.rowLimit };
}

export function catalogCurrency(value: unknown): CatalogCurrency {
  if (value === undefined || value === "USD") return "USD";
  if (value === "AUD") return value;
  throw new Error("Choose USD or AUD for both matching supplier exports.");
}

function prices(json: string, compareSku: (left: string, right: string) => number): Map<string, number> {
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Catalog must map SKU to cents.");
  const entries = Object.entries(value);
  if (entries.length !== [...json.matchAll(/"(?:[^"\\]|\\.)*"\s*:/g)].length) {
    throw new Error("Catalog must contain unique SKUs.");
  }
  if (entries.length !== [...json.matchAll(/:\s*\d+\s*(?=[,}])/g)].length) {
    throw new Error("Review the source prices. Use integer cents.");
  }
  const result = new Map<string, number>();
  for (const [sku, cents] of entries.sort(([left], [right]) => compareSku(left, right))) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(sku) ||
        typeof cents !== "number" || !Number.isSafeInteger(cents) || cents < 0) throw new Error("Use unique SKUs and integer cents.");
    result.set(sku, cents);
  }
  return result;
}

export function catalogSources(beforeJson: string, afterJson: string, ordering: "legacy" | "stable" = "legacy") {
  const compareSku = ordering === "stable"
    ? (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0
    : (left: string, right: string) => left.localeCompare(right);
  const before = prices(beforeJson, compareSku);
  const after = prices(afterJson, compareSku);
  const fingerprint = createHash("sha256").update(JSON.stringify([[...before], [...after]])).digest("hex");
  return { before, after, fingerprint };
}

export function compareCatalogs(beforeJson: string, afterJson: string, ordering: "legacy" | "stable" = "legacy") {
  const { before, after, fingerprint } = catalogSources(beforeJson, afterJson, ordering);
  const expected = new Map<string, { beforeCents: number | null; afterCents: number | null }>();
  for (const sku of new Set([...before.keys(), ...after.keys()])) {
    const beforeCents = before.get(sku) ?? null;
    const afterCents = after.get(sku) ?? null;
    if (beforeCents !== afterCents) expected.set(sku, { beforeCents, afterCents });
  }
  const unchanged = [...before].filter(([sku, cents]) => after.get(sku) === cents);
  return { fingerprint, expected, unchanged, artifact: JSON.stringify([...expected].map(([sku, change]) => ({ sku, ...change }))) };
}

export function orderFingerprint(fingerprint: string, currency: CatalogCurrency, contract?: SupplierContract) {
  if (contract) return createHash("sha256").update(JSON.stringify(["supplier-contract-v2", contract, fingerprint])).digest("hex");
  if (currency === "USD") return fingerprint;
  return createHash("sha256").update(JSON.stringify(["supplier-aud-v2", fingerprint])).digest("hex");
}

export function compareOrderCatalog(before: string, after: string, currency: CatalogCurrency, contract?: SupplierContract) {
  const result = compareCatalogs(before, after);
  if (Buffer.byteLength(result.artifact) > 64 * 1024) {
    throw new Error("The verified catalog report exceeds 64 KiB. Agree on a smaller comparison before proceeding.");
  }
  if (contract) {
    if (contract.currency !== currency) throw new Error("The comparison currency does not match the approved contract.");
    if ([before, after].some(value => {
      const count = Object.keys(JSON.parse(value)).length;
      return count < 1 || count > contract.rowLimit;
    })) throw new Error("The normalized input exceeds the agreed row limit.");
  }
  return { ...result, fingerprint: orderFingerprint(result.fingerprint, currency, contract) };
}

export function catalogReport(workspace: { read(name: string): string }) {
  const { fingerprint, expected } = compareCatalogs(workspace.read(beforeFile), workspace.read(afterFile));
  return {
    fingerprint,
    verifies(writtenFiles: string[]): boolean {
      if (!writtenFiles.includes(catalogReportFile)) return false;
      try {
        const report: unknown = JSON.parse(workspace.read(catalogReportFile));
        if (!Array.isArray(report) || report.length !== expected.size) return false;
        const seen = new Set<string>();
        for (const row of report) {
          if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).length !== 3) return false;
          const { sku, beforeCents, afterCents } = row;
          if (typeof sku !== "string" || seen.has(sku)) return false;
          const match = expected.get(sku);
          if (!match || match.beforeCents !== beforeCents || match.afterCents !== afterCents) return false;
          seen.add(sku);
        }
        return true;
      } catch {
        return false;
      }
    },
  };
}
