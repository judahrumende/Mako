import type Database from "better-sqlite3";

// Older finance stores have none of the rows in later tables. Supply those
// empty relations in queries, not by opening the ledger for migration.
const legacyTables = {
  bank_details: "name bsb accountNumber",
  bank_confirmation: "confirmedAt",
  business_identity: "name abn contact gst",
  purchase_budget: "id seedCents reserveCents reinvestPercent minimumReturnPercent",
  purchase_requests: "id agent merchant checkout reason amountCents expectedRevenueCents actualCents status createdAt",
  bank_receipts: "reference agent amountCents receivedAt confirmedAt",
  bank_reversals: "reference reversedAt reason",
  refund_claims: "reference state",
  refund_disputes: "reference resolution",
  bank_refunds: "statementId reference amountCents receivedAt confirmedAt",
  bank_card_routes: "reference agent merchantReference amountCents",
  bank_card_allocations: "reference batchReference grossCents feeCents active verifiedAt",
  bank_card_adjustments: "reference refundCents feeCents batchReference statementId receivedAt",
  card_adjustment_times: "statementId at",
  capital_changes: "id at amountCents priorCosts",
  purchase_payments: "id at",
  worker_cost_changes: "jobId totalCents deltaCents at",
  worker_cost_adjustments: "id jobId totalCents deltaCents review at",
  growth_worker_commitments: "jobId agentId actualCents",
  growth_acceptances: "reference customerId kind period evidence acceptedAt deliveryCostCents",
  growth_card_acceptances: "reference customerId kind period evidence acceptedAt deliveryCostCents",
  growth_sale_tax: "reference gstCents",
  growth_reconciliation: "id evidence cashExpensesCents laborCents holdsCents otherCommitmentsCents reconciledAt sourceFingerprint usdRateCents",
};

export function financeReadSchema(db: Database.Database) {
  const tables = new Set(db.prepare<[], string>("SELECT name FROM sqlite_schema WHERE type='table'").pluck().all());
  const missing = Object.entries(legacyTables).flatMap(([table, columns]) =>
    tables.has(table) ? [] : [`${table}(${columns.replaceAll(" ", ",")}) AS (SELECT ${columns.split(" ").map(() => "NULL").join(",")} WHERE 0)`]);
  function legacyColumn(table: string, column: string, defaultValue: "0" | "NULL") {
    if (tables.has(table) && !db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name=?").get(table, column)) {
      missing.push(`${table} AS (SELECT *, ${defaultValue} AS ${column} FROM main.${table})`);
    }
  }
  legacyColumn("bank_card_allocations", "verifiedAt", "0");
  legacyColumn("bank_card_adjustments", "batchReference", "NULL");
  legacyColumn("bank_reversals", "reason", "NULL");
  return {
    sql: (query: string) => missing.length ? `WITH ${missing.join(", ")} ${query}` : query,
    paymentEvidenceAvailable: tables.has("bank_receipts") && tables.has("bank_reversals") &&
      (!tables.has("bank_card_allocations") || tables.has("bank_card_routes") && tables.has("bank_card_adjustments")) &&
      (!tables.has("bank_card_adjustments") || tables.has("bank_card_allocations")),
  };
}

export function verifyFinanceReads(db: Database.Database) {
  const schema = financeReadSchema(db);
  if (!schema.paymentEvidenceAvailable) throw new Error("Incompatible payment evidence.");
  for (const [table, columns] of Object.entries(legacyTables)) {
    try {
      db.prepare(schema.sql(`SELECT ${columns.replaceAll(" ", ",")} FROM ${table} LIMIT 0`));
    } catch {
      throw new Error(`Incompatible finance records in ${table}.`);
    }
  }
}
