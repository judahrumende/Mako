import Database from "better-sqlite3";
import { financeStore } from "../manual-finance.js";
import { salesOffer } from "../sales-store.js";
import { compareSupplierExports } from "../skills/supplier-export.js";

const steps = ["enquire", "quote", "accept", "invoice", "settle", "deliver", "approve", "payout"];
const priceCents = salesOffer.amountCents;
const reference = "PRACTICE-001";
const agent = "practice";
const deposit = { reference, agent, statementId: "SAMPLE-BUYER-001", amountCents: priceCents, receivedAt: Date.UTC(2020, 0, 1) };

function sampleReport() {
  const { changes } = compareSupplierExports(
    "sku,unit_price\nBOX,5.00\nBAG,2.00\nTAPE,3.00",
    "sku,unit_price\nBOX,5.75\nLABEL,1.50\nTAPE,3.00",
  );
  const usd = (value: number | null) => value === null ? "—" : (value / 100).toFixed(2);
  return ["Practice supplier comparison (USD)", ...changes.map(({ sku, beforeCents, afterCents }) =>
    `${sku}  ${usd(beforeCents)} → ${usd(afterCents)}`)].join("\n");
}

// Replay only fixed examples. Never open the fleet database or accept caller-supplied financial evidence.
export function practiceOrder(events: string[]) {
  if (!Array.isArray(events) || events.length > steps.length + 4) throw new Error("Invalid practice order history.");
  const db = new Database(":memory:");
  try {
    const finance = financeStore(db);
    const seen = new Set<string>();
    let stage = "start";
    let next = 0;
    let costCents = 0;
    let report: string | null = null;
    const activeRevenue = () => finance.receipts(agent).find(row =>
      row.reference === reference && row.amountCents === priceCents)?.amountCents ?? 0;

    for (const event of events) {
      if (stage === "reverse" || seen.has(event)) throw new Error("This practice step cannot be repeated or reopened.");
      seen.add(event);
      if (stage === "invoice" && (event === "wrong" || event === "short" || event === "settle")) {
        const receipt = { ...deposit, reference: event === "wrong" ? "OTHER" : reference,
          amountCents: event === "short" ? priceCents - 1 : priceCents };
        if (receipt.reference !== reference || receipt.amountCents !== priceCents) continue;
        finance.confirm(receipt);
        costCents = 1_000; // Fictional processing cost remains incurred after reversal.
      } else if (event === "duplicate" && activeRevenue()) {
        finance.confirm(deposit);
        continue;
      } else if (event === "reverse" && activeRevenue()) {
        finance.reverse(reference, agent, "Practice reversal");
        if (stage === "payout") finance.reverse("PRACTICE-PAYOUT", "owner", "Practice payout correction");
        report = null;
        stage = event;
        continue;
      }
      if (event !== steps[next] || typeof event !== "string") throw new Error("Practice steps must be completed in order.");
      if (event === "deliver") {
        if (!activeRevenue()) throw new Error("Delivery requires matching settlement.");
        report = sampleReport();
      }
      if (event === "payout") {
        finance.confirm({ agent: "owner", reference: "PRACTICE-PAYOUT", statementId: "SAMPLE-OWNER-001",
          amountCents: activeRevenue() - costCents, receivedAt: Date.UTC(2020, 0, 2) });
      }
      stage = event;
      next++;
    }
    const revenueCents = activeRevenue();
    const payoutCents = finance.receipts("owner")[0]?.amountCents ?? 0;
    return { stage, revenueCents, profitCents: revenueCents - costCents, payoutCents, report, reference, priceCents, costCents };
  } finally {
    db.close();
  }
}
