# Home outcomes acceptance

The Home uses the existing fleet, Chief work, readiness and finance reads. The
finance position includes the payout summary and calendar derived from the same
capital read. Verified credits less returns count toward the minimum. The
minimum is a target, not a bank balance. Profit remains unconfirmed until the
existing reconciliation and cost allocation checks pass.

## Disposable verification

Use Node 22 and run the following from the repository root.

```sh
pnpm build:workspace
pnpm typecheck
pnpm exec vitest run src/__tests__/home-outcomes.test.ts src/__tests__/finance-position.test.ts src/__tests__/owner-payout-calendar.test.ts src/__tests__/operating-expense-dashboard.test.ts
node --import tsx scripts/verify-home-outcomes.mjs
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-home-outcomes.mjs
```

The four test files passed 69 tests. Chromium and WebKit passed the Home
journey in Light and Dark, including 320 px layout, missing cost allocation,
a reconciled loss, payout gaps, browser offline mode and recovery.
The browser test takes the browser offline and restores access to the local
server. It does not establish host network outage detection or live bank
statement connectivity. Existing
connectivity and dispatch recovery gates remain in force. No provider, bank,
payment or customer effects were exercised.
