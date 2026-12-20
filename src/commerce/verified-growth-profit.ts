import type { growthAccountingReads } from "../growth-accounting.js";
import type { growthCostSources } from "../growth-cost-sources.js";
import { businessSalesStatus } from "../integrations/business-sales.js";

type Growth = ReturnType<typeof growthAccountingReads>;
type Capital = ReturnType<Growth["capital"]>;

export function verifiedGrowthProfit(capital:Capital, growth:Growth, source:ReturnType<typeof growthCostSources>|null,
  purchasesCents:number, now:number) {
  const review=capital.review;
  const allocations=growth.costAllocations();
  const tools=businessSalesStatus();
  if (!capital.reconciled || !review || review.reconciledAt>now || !source || source.pending ||
      source.unreportedCalls || tools.unreportedCalls || tools.unreportedReadCalls ||
      !source.usage.every(agent=>agent.charges.every(charge=>charge.status==="actual" && charge.costNanos!==null)) ||
      allocations.some(row=>!row.purpose)) return null;
  const allocatedCash=allocations.filter(row=>row.category==="cash").reduce((n,row)=>n+row.amountCents,0);
  const pinned=growth.acceptanceHistory().reduce((sum,sale)=>{
    const delivery=allocations.filter(row=>row.target===sale.reference && row.category==="cash" && row.purpose==="delivery")
      .reduce((n,row)=>n+row.amountCents,0);
    const worker=capital.workers.filter(row=>row.reference===sale.reference).reduce((n,row)=>n+row.actualCents,0);
    return sum+Math.max(0,sale.deliveryCostCents-delivery-worker);
  },0);
  // Unallocated cash or purchases may already include the remaining pinned delivery costs.
  if (allocatedCash>review.cashExpensesCents || (pinned>0 && (allocatedCash<review.cashExpensesCents || purchasesCents>0))) return null;
  const workerCash=capital.workers.reduce((n,row)=>n+row.actualCents,0);
  const profit=capital.acceptedCents-capital.gstCents-capital.cardFeesCents-review.cashExpensesCents-
    review.laborCents-purchasesCents-workerCash-pinned;
  // Keep the existing financial authority ceiling even when the evidence supports more.
  return Number.isSafeInteger(profit)?Math.min(profit,capital.contributionCents):null;
}
