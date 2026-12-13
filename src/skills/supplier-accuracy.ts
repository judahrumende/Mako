import { createHash } from "node:crypto";
import { catalogSources, orderFingerprint, type CatalogCurrency, type SupplierContract } from "./catalog-report.js";

export type ReportInput = {
  orderId: string; currency: CatalogCurrency; contract?: SupplierContract;
  before: string; after: string; fingerprint: string; artifact: string;
};
export type SupplierReport = { summary: string; printable: string; csv: string };

function mismatch(section: string): never {
  throw new Error(`Review the ${section}. It does not match the approved source files.`);
}

export function verifyOriginalExports(files: { before: string; after: string }, fingerprint: string,
  currency: CatalogCurrency, contract?: SupplierContract, ordering: "stable" | "legacy" = "legacy") {
  function prices(side: "before" | "after") {
    const label = side === "before" ? "Old file" : "New file";
    const lines = files[side].replace(/^\uFEFF/, "").split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    if (lines.length < 2 || lines.length > (contract?.rowLimit ?? 1000) + 1) mismatch(`${label} row count`);
    const [headers, ...rows] = lines.map((line, index) => {
      const cells = [];
      const field = /(?:"([^"\r\n]*)"|([^,"\r\n]*)),/y;
      const record = `${line},`;
      while (field.lastIndex < record.length) {
        const match = field.exec(record);
        if (!match) throw new Error(`${label}: CSV row ${index + 1}: check the quotation marks around each field.`);
        cells.push(match[1] ?? match[2]);
      }
      return cells;
    });
    const mapping = contract?.[side] ?? { sku: "sku", price: "unit_price" };
    if (new Set(headers).size !== headers.length || !headers.includes(mapping.sku) || !headers.includes(mapping.price)) {
      mismatch(`${label} column mapping`);
    }
    const entries = new Map<string, number>();
    for (const row of rows) {
      if (row.length !== headers.length) mismatch(`${label} columns`);
      const cells = new Map(headers.map((header, index) => [header, row[index]]));
      const sku = cells.get(mapping.sku);
      const price = cells.get(mapping.price);
      if (!sku || entries.has(sku) || !price || !/^\d{1,12}(\.\d\d?)?$/.test(price)) mismatch(`${label} item`);
      cells.delete(mapping.sku);
      cells.delete(mapping.price);
      for (const [name, value] of cells) {
        if (!contract || (name !== "unit" && name !== "currency" && name !== "supplier") || contract[name] !== value) {
          mismatch(`${label} scope`);
        }
      }
      const [whole, fraction = ""] = price.split(".");
      entries.set(sku, Number(BigInt(whole + fraction.padEnd(2, "0"))));
    }
    return [...entries].sort(([a], [b]) => ordering === "legacy" ? a.localeCompare(b) : a < b ? -1 : a > b ? 1 : 0);
  }
  const original = createHash("sha256").update(JSON.stringify([prices("before"), prices("after")])).digest("hex");
  if (orderFingerprint(original, currency, contract) !== fingerprint) mismatch("original CSV prices and approved mapping");
}

function total(prices: Map<string, number>) {
  let sum = 0n;
  for (const price of prices.values()) sum += BigInt(price);
  return sum;
}

export function checkedChanges(input: Omit<ReportInput, "orderId">,
  ordering: "legacy" | "stable" = "legacy") {
  const { before, after, fingerprint } = catalogSources(input.before, input.after, ordering);
  if (orderFingerprint(fingerprint, input.currency, input.contract) !== input.fingerprint) mismatch("source fingerprint");

  const changes = [];
  let unchanged = 0;
  for (const [sku, beforeCents] of before) {
    if (beforeCents === after.get(sku)) unchanged++;
    else changes.push({ sku, beforeCents, afterCents: after.get(sku) ?? null });
  }
  for (const [sku, afterCents] of after) {
    if (!before.has(sku)) changes.push({ sku, beforeCents: null, afterCents });
  }
  if (JSON.stringify(changes) !== input.artifact) mismatch("JSON change rows");
  return { before, after, unchanged, changes: changes.length };
}

export function verifySupplierAccuracy(input: ReportInput, report: SupplierReport) {
  const { before, after, unchanged, changes } = checkedChanges(input);
  const removed = changes + unchanged - after.size;
  const added = changes + unchanged - before.size;
  const { contract, currency, orderId } = input;
  const heading = ["Archipelago supplier price audit", `Order ${orderId}`];
  if (contract) heading.push(`Supplier: ${contract.supplier}`, `Price unit: ${contract.unit}`);
  heading.push(`Currency: ${currency}`);
  const counts = `Original items: ${before.size}. Updated items: ${after.size}.\n` +
    `${changes - added - removed} changed, ${added} added, ${removed} removed, ${unchanged} unchanged`;
  if (!report.summary.includes(counts)) mismatch("item totals");
  if (report.summary !== `${heading.join("\n")}\n${counts}\nMatched by exact SKU. Unit prices only. No purchase quantities were verified.`) {
    mismatch("report scope or conclusion");
  }

  const label = currency.toLowerCase();
  const sheet = `sku,old_${label}_unit_price,new_${label}_unit_price,status`;
  const [headingText, ...rows] = report.printable.slice(report.summary.length + 2).split("\n");
  const [header, ...csv] = report.csv.split("\r\n");
  if (!report.printable.startsWith(`${report.summary}\n\n`) || headingText !== "SKU | Status | Original | Updated") mismatch("printable summary");
  if (header !== sheet) mismatch("CSV header");
  if (rows.length !== changes + unchanged) mismatch("printable row count");
  if (csv.length !== changes) mismatch("CSV row count");
  const seen = new Set<string>();
  let original = 0n, updated = 0n, index = 0;
  function cents(text: string, price: number | undefined) {
    if (price === undefined && text === "Absent") return 0n;
    if (!/^(0|[1-9]\d*)\.\d{2}$/.test(text) || price === undefined) mismatch("printable price");
    const value = BigInt(text.replace(".", ""));
    if (value !== BigInt(price)) mismatch("printable price");
    return value;
  }
  for (const row of rows) {
    const fields = row.split(" | ");
    const [sku, status, oldPrice, newPrice] = fields;
    if (fields.length !== 4 || seen.has(sku) || !before.has(sku) && !after.has(sku)) mismatch("printable row");
    seen.add(sku);
    const old = before.get(sku), current = after.get(sku);
    original += cents(oldPrice, old);
    updated += cents(newPrice, current);
    const expected = old === current ? "Unchanged" : old === undefined ? "Added" : current === undefined ? "Removed" : "Changed";
    if (status !== expected) mismatch("printable status");
    if (status !== "Unchanged" && csv[index++] !== `${sku},${old === undefined ? "" : oldPrice},${current === undefined ? "" : newPrice},${status}`) {
      mismatch("CSV change row");
    }
  }
  if (original !== total(before) || updated !== total(after)) mismatch("unit price totals");
  return { state: "verified" as const, inputFingerprint: input.fingerprint, currency,
    unitPriceChecksumsCents: { before: String(original), after: String(updated) } };
}
