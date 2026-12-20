import fs from "node:fs";
import type Database from "better-sqlite3";
import { agentDirectory } from "../fleet-paths.js";
import { cents, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { evaluateGrowth } from "../growth-policy.js";
import { createGrowthPilotStore } from "../growth-pilots.js";
import { salesText, salesOrganizationIds } from "../sales.js";
import { demandStore } from "../sales-demand.js";
import { withSales } from "../sales-store.js";
import { bankPayment } from "../order-operations.js";
import { exactPayment } from "../payment-evidence.js";
import { currentObligations, growthEvidence, proposalEvidence, providerCostEvidence, type Finance } from "./growth-evidence.js";

const chief = "chief-of-staff";

type GrowthReservation = { jobId: string; agentId: string; method: number; reference: string; maxSpend: number };

export function reserveGrowthWorkerInTransaction(db: Database.Database, finance: Finance, input: GrowthReservation): boolean {
  if (!db.inTransaction) throw new Error("Reserve growth funding in the finance transaction.");
  const { configured, authority } = proposalEvidence(db, finance);
  if (!configured) return false;
  const limit = input.method === 9 ? authority.availableUsdCents : authority.growthUsdCents;
  if (!authority.reconciled || authority.methods.find(method => method.method === input.method)?.blocker ||
      !authority.fundedReferences.some(order => order.reference === input.reference && order.methods.includes(input.method)) ||
      !Number.isSafeInteger(input.maxSpend) || input.maxSpend < 0 || input.maxSpend > limit ||
      fs.existsSync(agentDirectory(input.agentId))) {
    throw new Error("Review the funded work and current growth allocation before creating a worker.");
  }
  growthAccounting(db).reserveWorker(input.jobId, input.agentId, input.reference,
    Math.ceil(input.maxSpend * (authority.rate ?? 0) / 100));
  return true;
}

export function reserveGrowthWorker(input: GrowthReservation) {
  return withFinanceDatabase((db, finance) => db.transaction(() =>
    reserveGrowthWorkerInTransaction(db, finance, input)).immediate());
}

export function executeGrowthCommand(payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Choose a growth action.");
  const input = Object.fromEntries(Object.entries(payload));
  if (input.approved !== true) throw new Error("Confirm the exact owner action.");
  return withFinanceDatabase((db, finance) => db.transaction(() => {
    const accounting = growthAccounting(db);
    const pilots = createGrowthPilotStore(db, finance);
    const now = Date.now();
    if (input.action === "accept") {
      const { orders, payments } = currentObligations(db, finance, now);
      const order = orders.find(row => row.id === input.id);
      if (!order?.paid || !order.deliveryReceipt) throw new Error("Confirm an exact paid and delivered comparison first.");
      if (order.kind === "monitoring") {
        const receipt = exactPayment(payments, { agent: chief, reference: order.invoiceId, amountCents: order.amountCents });
        const bankMonth = receipt ? new Intl.DateTimeFormat("sv-SE", {
          timeZone: "Australia/Sydney", year: "numeric", month: "2-digit",
        }).format(receipt.receivedAt) : null;
        const utcMonth = receipt ? new Date(receipt.receivedAt).toISOString().slice(0, 7) : null;
        if (!receipt || (utcMonth !== order.period && bankMonth !== order.period)) {
          throw new Error("Confirm monitoring receipts against the actual paid UTC period.");
        }
      }
      const customerId = salesText(input.customerId, "independent customer identifier", 100).toLowerCase();
      const organizations = new Map(salesOrganizationIds().map(row => [row.leadId, row.organizationId]));
      const priorReferences = new Set(orders.filter(row =>
        row.leadId === order.leadId || organizations.get(row.leadId) === organizations.get(order.leadId)).map(row => row.invoiceId));
      if (accounting.acceptanceHistory().some(row => priorReferences.has(row.reference) && row.customerId !== customerId)) {
        throw new Error("Use the same organization identifier for this customer's repeat purchases.");
      }
      const gstCents = order.gstCents ?? cents(input.legacyGstCents, 0);
      if (gstCents > order.amountCents) throw new Error("GST cannot exceed the agreed invoice.");
      const taxEvidence = order.gstCents === null ? salesText(input.taxEvidence, "actual legacy invoice GST evidence", 500) : undefined;
      accounting.accept({
        reference: order.invoiceId, customerId,
        kind: order.kind, period: order.period, evidence: salesText(input.evidence, "customer acceptance evidence", 1000),
        deliveryCostCents: cents(input.deliveryCostCents, 0), acceptedAt: Date.now(),
        gstCents, taxEvidence,
      }, now);
    } else if (input.action === "resolve-tax") {
      accounting.resolveTax(salesText(input.reference, "invoice reference", 100), cents(input.gstCents, 0),
        salesText(input.evidence, "verified invoice GST evidence", 500));
    } else if (input.action === "reconcile") {
      const sourceFingerprint = growthCostFingerprint();
      if (!sourceFingerprint) throw new Error("Review unavailable provider cost records first.");
      accounting.reconcile({
        evidence: salesText(input.evidence, "verified bank and cost reconciliation evidence", 1000),
        cashExpensesCents: cents(input.cashExpensesCents, 0), laborCents: cents(input.laborCents, 0),
        holdsCents: cents(input.holdsCents, 0), otherCommitmentsCents: cents(input.otherCommitmentsCents, 0),
        reconciledAt: Date.now(), sourceFingerprint,
        usdRateCents: input.usdRateCents === null || input.usdRateCents === undefined ? null : cents(input.usdRateCents),
      });
    } else if (input.action === "allocate-cost") {
      const { capital, orders, pilots, source } = growthEvidence(db, finance, now);
      if (!capital.reconciled) throw new Error("Reconcile verified costs before allocating them.");
      const category = input.category;
      if (category !== "cash" && category !== "labor") throw new Error("Choose cash expense or economic labor.");
      const purpose=input.purpose;
      if (purpose!==undefined && purpose!==null && purpose!=="acquisition" && purpose!=="delivery" &&
          purpose!=="support" && purpose!=="shared") throw new Error("Choose a valid cost purpose.");
      const target = salesText(input.target, "order invoice, experiment or shared reference", 100);
      if (target!=="shared" && !orders.some(order => order.invoiceId === target) &&
          !accounting.acceptanceHistory().some(order=>order.reference===target) &&
          !pilots.some(pilot=>pilot.reference===target) &&
          !(/^test:[1-9]\d*$/.test(target) && withSales(sales => {
            demandStore(sales);
            return sales.prepare("SELECT 1 FROM demand_experiments WHERE id=? AND 'test:' || id=?").get(target.slice(5), target);
          }))) {
        throw new Error("Choose an existing order or experiment, or use the shared target.");
      }
      const sourceId = salesText(input.sourceId, "unique expense or time source ID", 128).toUpperCase();
      if (sourceId.startsWith("PROVIDER:")) {
        const charge = providerCostEvidence(source, orders)?.find(row => row.sourceId === sourceId);
        if (!charge || charge.costNanos === null || category !== "cash" || (charge.target && charge.target !== target)) {
          throw new Error("Use the confirmed provider charge and its recorded job or acquisition test.");
        }
      }
      accounting.allocateCost({ sourceId, target, category, purpose,
        amountCents: cents(input.amountCents), evidence: salesText(input.evidence, "verified cost evidence", 1000) });
    } else if (input.action === "worker-cost" || input.action === "close-worker") {
      const worker = accounting.allocations().find(row => row.jobId === input.jobId && row.agentId === input.agentId);
      if (!worker) throw new Error("This request does not match the current Worker allocation. Reload Finance before updating costs.");
      const closing = input.action === "close-worker";
      if (closing) {
        const { capital } = finance.cashCapital(undefined, now);
        if (!capital.reconciled ||
          (finance.orderPayments(chief, now).some(receipt => receipt.reference === worker.reference) &&
            !capital.sales.some(sale => sale.reference === worker.reference))) {
          throw new Error("Review the completed or reversed funded work and reconcile actual costs before releasing its remaining commitment.");
        }
      }
      accounting.recordWorkerCost(worker.agentId, cents(input.actualCents, 0),
        salesText(input.evidence, "verified worker cost evidence", 1000));
      if (closing) accounting.closeWorker(worker.agentId);
    } else if (input.action === "issue") {
      if (!finance.bank()) throw new Error("Confirm the receiving bank details before issuing a pilot invoice.");
      return pilots.issue(input, evaluateGrowth(growthEvidence(db, finance, now).policyInput, now));
    } else {
      const id = salesText(input.id, "pilot order ID", 64);
      if (input.action === "accept-pilot") {
        const pilot = pilots.find(id, now);
        if (!pilot?.activePaid || pilot.cancelledAt !== null ||
            (pilot.kind === "product" ? !pilot.fulfilled :
              !pilot.usageCount || !pilot.period || pilot.period >= new Date(now).toISOString().slice(0, 7))) {
          throw new Error("Confirm a fulfilled product or completed monitoring period with active payment.");
        }
        const gstCents = cents(input.gstCents, 0);
        if (gstCents > pilot.amountCents) throw new Error("GST cannot exceed the agreed invoice.");
        accounting.accept({
          reference: pilot.reference, customerId: pilot.customerId, kind: pilot.kind, period: pilot.period,
          evidence: salesText(input.evidence, "customer acceptance evidence", 1000),
          deliveryCostCents: cents(input.deliveryCostCents, 0), acceptedAt: Date.now(),
          gstCents,
        }, now);
        return null;
      }
      if (input.action === "settle") return pilots.settle(id, bankPayment(
        salesText(input.statementId, "statement ID", 128), input.amountAud, input.date));
      if (input.action === "reverse") return pilots.reverse(id, salesText(input.reason, "actual refund or reversal evidence", 500));
      if (input.action === "fulfill") return pilots.fulfillProduct(id, input.approved);
      if (input.action === "compare") return pilots.useMonitoring(id, input);
      if (input.action === "cancel") {
        const pilot = pilots.find(id, now);
        if (pilot && accounting.accepted(now).some(row => row.reference === pilot.reference)) throw new Error("This delivery was accepted. Record an actual refund or reversal.");
        return pilots.cancel(id, input.approved);
      }
      throw new Error("Choose a valid growth action.");
    }
    return null;
  }).immediate());
}
