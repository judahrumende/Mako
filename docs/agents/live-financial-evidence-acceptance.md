# Live financial and recovery evidence

The Live feed reads the existing finance ledger and each agent's scoped
snapshot. Confirmed receipts and reversals remain separate events. Owner
payouts belong to the fleet and distinguish a business debit from a receiving
credit, return, recovery or fee. Operating costs retain their original currency.
Model usage is shown in USD with an estimate label when the provider has not
been reconciled. An unresolved charge is linked to review.

Recovery entries use recorded job transitions and link to the original job.
Pause and review links lead to the existing controls. Connectivity recovery
continues only eligible work under the existing authority checks. Independent
Owner pauses and uncertain effects remain blocked. Live does not dispatch,
resume, reconcile or pay anything while reading evidence.

## Disposable verification

Run under Node 22:

```sh
pnpm exec vitest run src/__tests__/live-feed.test.ts src/__tests__/workspace-activity.test.ts src/__tests__/finance-position.test.ts src/__tests__/manual-finance.test.ts src/__tests__/owner-payout-calendar.test.ts src/__tests__/owner-payout-submission.test.ts
pnpm typecheck
pnpm build:workspace
node --import tsx scripts/verify-live-business.mjs
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-live-business.mjs
node --import tsx scripts/verify-live-evidence.mjs
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-live-evidence.mjs
```

The service fixtures exercise duplicate payout statements, a mismatched
receiving credit, a returned payout, separate Business costs and recovery
attempts. The browser fixture checks both themes at 320 and 1440 pixels,
preserved focus, filters, scope changes and delayed or older responses.
The fixtures use isolated local state and block external fetches. Provider
charges, bank statements and real connectivity recovery still require their
independent production verification. No live effects were performed.
