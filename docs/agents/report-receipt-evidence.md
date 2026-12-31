# Paid report delivery and recovery evidence for #366

Reviewed at `6b17aedff99084156ff2fb01993d83b30e763c72`. This supplements
the [effect inventory](external-effect-inventory.md) for generic HTTPS
report delivery. Sales mail, buyer download and acceptance use separate
evidence. All external observations here are synthetic.

## Authority and identity

| Boundary | Owner and evidence | Stop or recovery rule |
| --- | --- | --- |
| Local admission | `orderOperations.issue` → `createOrderStore.create` in `src/orders.ts`. The agent's `bank_report_orders` row binds order ID, invoice derived from agent and ID, recipient, prompt, price, catalog fingerprint, currency, contract, verified artifact and a random delivery key. | Opt-in required. No expiring consent revision is stored here. Changed terms under the same ID fail. |
| Local settlement and Job | `settle` confirms Finance evidence. `enqueue` checks the invoice, agent and amount, then calls `JobStore.enqueueOnce` with invoice as Job ID. | Finance, order and Job stores commit separately. Resume a lost enqueue reply by invoice ID. No separate delivery fee reservation appears here. |
| Intent | `orderOperations.tick` in `src/order-operations.ts` takes the fleet reports lock. `tickReports` checks pause and unattended authority. `prepareWithPayment` rechecks active payment and pins successful verified output and connector ID before dispatch. | The lock serializes ticks and retry resets. Reversal is independent. Payment can change during HTTP. |
| Uncertain write | `connector` hashes the JSON pair of normalized HTTPS URL and configured account label. It checks the approved recipient and posts recipient and artifact with the persisted Idempotency-Key, a 10 s timeout and redirects disabled. | The configuration flag asserts durable replay. The configurable endpoint has no identified primary contract here. Actual credential ownership, deduplication lifetime, atomicity and lookup remain unverified. |
| Acknowledgement | A successful JSON response must have a nonblank receipt string of at most 512 characters. `recordReceipt` updates only the matching order and connector with a null receipt. A conflicting value fails. | Timeout, invalid receipt or local write failure can leave a pinned intent. A stored receipt prevents redispatch. It cannot establish buyer acceptance or active settlement. |
| Scheduling | `report_delivery_retries` stores order ID, checks and next_check. Caught failures delay by 15 seconds times two to the new failure count. Five failures stop automatic checks for that order. `retry` clears this row. | Death before the catch can skip the counter. A manual reset proves nothing about external acceptance. Other eligible orders can progress on subsequent ticks. |

## Observed fixture outcomes

- Existing `artifact-delivery-crash.test.ts` kills a child after synthetic
  acceptance before response. Recovery keeps one effect and blocks unpaid
  and reversed release.
- `report-receipt-boundary.test.ts` with `fixtures/report-receipt-tick.ts`
  runs the real scheduler. A SQLite trigger aborts the local receipt update
  after a valid response. After SIGKILL a fresh read shows delivering, null
  receipt and one failed check. A changed account cannot reach the endpoint.
  Restoring the original account and retrying yields two identical attempts,
  one synthetic effect and one receipt. Killing after that completed tick
  leaves no retry row and a fresh tick sends nothing. These kills follow
  tick completion and do not exercise death between commit and retry cleanup.
- Holding the HTTP response while reversing payment leaves one late receipt
  in the database. The order stays reversed and explicit retry plus tick
  makes no second call. The test verifies URL, method, redirect policy,
  synthetic authorization, durable key and exact body.

## Owner handoffs

1. **Replay lifetime.** `tickReports` lacks a first-dispatch timestamp or
   verified retention bound. To evaluate a finite-window provider, expire
   its synthetic key after acceptance while blocking local receipt storage.
   The next eligible tick can submit again. This risk depends on provider
   semantics. No real duplicate was observed. Require verified replay scope
   and lifetime or hold the affected order for exact read-back. An absent
   response cannot clear intent. An unchanged label cannot prove a rotated
   credential still names the original account.
2. **Reversal visibility.** `orderView` returns early for reversed payments.
   `orderOperations.show` omits the late receipt even when the row contains
   it. The order read owner can expose a separate scoped delivery observation
   while retaining reversed status. Test late success and lost response with
   no resend or revenue restoration. `recordManualDelivery` requires active
   payment and cannot reconcile a pinned automatic catalog delivery.

## Changes since the linked inventory

- `commerce/clone-provisioning.ts` rechecks authority at publication.
  `clone-provisioning.test.ts` covers mandate, Manager, funding and uncertain
  publication through expiry with the original peer reservation.
- `commerce/managed-retirement.ts` checks Chief decision, obligations and
  spend. The operation store and agent pause commit separately.
  `reconcileManagedDrains` restores missing pause for retired identities.
  `managed-retirement.test.ts` covers unknown commitments and retained ownership.
- `discovery-commercial-replay-proof.test.ts` exercises acknowledged page
  recovery and competing schedulers. `customer-onlinepay.test.ts` exercises
  uncertain creation and mismatched lookup. Live consistency remains unknown.

Run in Bash with Node 22.24.0 and pnpm 10.28.1 after frozen install with
the SQLite native build enabled.

```sh
pnpm exec vitest run src/__tests__/{report-receipt-boundary,artifact-delivery-crash,orders,order-reads,report-order-pay-gate}.test.ts --maxWorkers=1
pnpm exec tsc --noEmit --strict --skipLibCheck --target ES2022 --module NodeNext --jsx react-jsx src/__tests__/report-receipt-boundary.test.ts src/__tests__/fixtures/report-receipt-tick.ts
```
