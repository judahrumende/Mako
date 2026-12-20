// Amounts are cumulative, verified earnings after obligations and minimum reserves.
// Percentages describe approved shares. Unassigned cents remain protected.
type AllocationInput = {
  netCents: number;
  paidCents: number;
  targetCents: number;
  remainingMinimumCents: number;
  growthPercent: number;
  additionalOwnerPercent?: number;
  growthCeilingCents?: number;
};

function nonnegative(value:number) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error("Invalid allocation amount.");
  return value;
}

function percent(value:number) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 100) throw Error("Invalid allocation share.");
  return value;
}

function share(cents:number, percentage:number) {
  return Number(BigInt(cents) * BigInt(percentage) / 100n);
}

export function allocateSurplus(input:AllocationInput) {
  const net = nonnegative(input.netCents);
  const paid = nonnegative(input.paidCents);
  const target = nonnegative(input.targetCents);
  const minimum = nonnegative(input.remainingMinimumCents);
  const growthPercent = percent(input.growthPercent);
  const ownerPercent = percent(input.additionalOwnerPercent ?? 0);
  const ceiling = input.growthCeilingCents === undefined ? Number.MAX_SAFE_INTEGER : nonnegative(input.growthCeilingCents);
  if (growthPercent + ownerPercent > 100) throw Error("Allocation shares exceed 100%.");

  const available = Math.max(0,net-paid);
  const minimumPayableCents = Math.min(available,minimum);
  // A sufficient balance does not establish that the Owner received the minimum.
  const surplusCents = minimum ? 0 : Math.max(0,net-target);
  // An explicitly approved additional Owner share may be included in the
  // same payment that satisfies the minimum. Growth waits for verification.
  const ownerShare = share(Math.max(0,net-target),ownerPercent);
  const payableCents = Math.min(available, Math.max(0,Math.min(net,target+ownerShare)-paid));
  const growthCents = Math.min(share(surplusCents,growthPercent),ceiling,available-payableCents);
  return {minimumPayableCents,surplusCents,growthCents,additionalOwnerCents:Math.max(0,payableCents-minimumPayableCents),
    protectedCents:available-payableCents-growthCents,payableCents};
}

// The private rehearsal illustrates the historical 50/30/20 split. It has no
// connection to saved live policy or payment authority.
export function practiceAllocation(input:Omit<AllocationInput,"growthPercent"|"additionalOwnerPercent"|"growthCeilingCents">) {
  return allocateSurplus({...input,growthPercent:30,additionalOwnerPercent:50});
}
