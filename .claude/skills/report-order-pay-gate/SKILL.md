---
name: report-order-pay-gate
description: Check the report order payment gate when changing invoice settlement, job queueing, or bank receipt and reversal handling.
---

# Report order payment gate

Use this skill when you change report invoice settlement, queueing, or payment reversal code. It checks that report work cannot enter the job queue without exact active payment evidence.

## Property

Every call to `OrderJobs.enqueue` for a report order must observe exact, active payment evidence for that order's invoice. Direct transfers require the exact active bank receipt. Card orders require an exact captured sale, a matching allocation of one actual net bank deposit, current merchant verification, and no recorded reversal or adjustment.

If this property breaks, Archipelago can spend provider credits on work that the customer has not paid for or whose payment was reversed.

## Run the check

Use Node.js 22 because this checkout's `better-sqlite3` binary is built for Node.js 22. On this Mac, run:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH pnpm exec vitest run src/__tests__/report-order-pay-gate.test.ts
```

The test runs 256 action traces. Each trace creates one order, then applies every four-action sequence over exact settlement, short settlement, enqueue, and reversal. It calls the real `createOrderStore` and `financeStore` implementations with a temporary SQLite database. A fake `OrderJobs` port records the receipt state at each enqueue.

The check passes only when every recorded enqueue has the matching 1,250-cent active receipt and the report prompt belongs to that invoice. The fixture sends no real bank request, provider request, or customer message.

For card-linked orders also run:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH pnpm exec vitest run src/__tests__/onlinepay.test.ts src/__tests__/manual-finance.test.ts
```

The card fixture checks a lost checkout response, capture without payment authority, a wrong net deposit, exact settlement, replay, a verified delivery, a merchant hold, and an actual bank debit. The finance test checks two allocations against one net deposit, stale verification, and durable adjustments.

The historical scratch mutation harness (`prove-mutation.mjs`) predates the
transaction-based payment gate and is out of sync. Its result is not current
verification evidence. Run the unchanged-source trace and card checks above
for the current implementation.

## Read failures

The test reports a real property failure when an enqueue record has no exact active receipt, has a reversed receipt, or uses another order's prompt. Read the trace and the recorded receipt state. Fix the payment or queue transition in the product code. Do not weaken the property to make a broken trace pass.

If the test fails before it records an enqueue, check whether the failure matches a valid rejected action such as a short payment or an enqueue before settlement. Then check whether the failure is from the fixture, SQLite, or the code under test. Keep infrastructure failures inconclusive.

## Coverage and limits

The check covers `createOrderStore`'s `settle`, `enqueue`, and `reverse` operations in `src/orders.ts`. It covers `financeStore`'s `confirm`, `receipts`, `reverse`, and `reversed` operations in `src/manual-finance.ts`.

Also run `bank-reconciliation.test.ts`, `orders.test.ts` and
`order-reads.test.ts` for service replay, stale catalog inputs, invoice Job
identity and execution checks. These use disposable local records and do not
establish live settlement or multiprocess crash safety.

The trace bound is four actions per order over four action types. The check exhausts those sequences, but does not prove behavior for longer traces. Queue creation and delivery preparation hold a finance transaction during payment checks. Worker execution rechecks active payment evidence. The tests do not exhaust multiprocess races, verify an actual merchant account or bank statement, or cover a reversal while an external delivery is in flight.

No TLC or other model checker is installed in this environment, and Java is unavailable. This check runs generated action sequences against the real TypeScript implementation instead of checking a separate hand-written model. Treat it as bounded verification, not an unbounded proof.

## Keep the check in sync

Recheck this skill when a change touches `src/orders.ts` functions `createOrderStore`, `settle`, `enqueue`, or `reverse`, or `src/manual-finance.ts` functions `financeStore`, `confirm`, `receipts`, `reverse`, or `reversed`. Read the changed code before deciding that the test still represents it.

If an intended behavior change makes the property false, stop and report the counterexample in order and invoice terms. Do not relax the property without a product decision. If the intended design preserves the property through a different transition, update the test and this skill together.

Sync commit: none. The covered source files are untracked in this checkout, so `1ad6e13a3cb25a388893a6b2a0a9172b532ac6e8` does not contain the code checked here. After a commit contains the covered source and this check, rerun the check and replace this record with that commit's full hash.
