# A6 Owner surface fixture audit

Candidate: `474c6624b65c7a2d7e5a12f342d9ed0eee4a8ccf` (detached disposable checkout)

This is a read-only crosswalk of existing fixture coverage for Issue #367. It does
not claim live provider, customer, bank, device, or browser evidence. All external
responses described by the tests below are synthetic fixtures.

## Existing evidence seams

| Owner concern | Existing source seam | Fixture coverage | Boundary |
| --- | --- | --- | --- |
| Home and Business Home: real work versus research and commercial evidence | `src/commerce/commercial-proof-projection.ts`, `src/commerce/growth-snapshot.ts`, `src/dashboard/public/workspace-pages.js` | `src/__tests__/commercial-proof-projection.test.ts`, `commercial-read-projections.test.ts`, `command-centre-reads.test.ts`, `sales-dashboard.test.ts` | Commercial projection empty-fleet test is read-only; sales dashboard supplies fixture search/mail and ledger records. No live customer or sales proof. |
| Jobs and Live: attempt, sources, committed artifacts, last confirmed state and partial failure | `src/jobs/job-execution-evidence.ts`, `src/jobs/workspace-reads.ts` | `src/__tests__/job-execution-evidence.test.ts`, `jobs.test.ts`, `command-centre-reads.test.ts` | Tests cover scoped fixture records, stale/partial reads and unreadable optional stores. They do not observe a live Worker or provider. |
| Inbox: scoped decisions and stable recovery identity | Conversation admission and job recovery projections | `src/__tests__/job-execution-evidence.test.ts`, `conversation-admission.test.ts`, `command-centre-reads.test.ts` | Fixture identities and local persistence only; no real user decision was replayed. |
| Finance: receipts, settlement, costs, reversals, reserves, payout and bank evidence | `src/commerce/portfolio-finance.ts`, `src/manual-finance.ts`, `src/dashboard/onlinepay.ts`, `src/dashboard/public/workspace-finance.js` | `src/__tests__/portfolio-finance.test.ts`, `manual-finance.test.ts`, `onlinepay.test.ts`, `customer-onlinepay.test.ts`, `sales-dashboard.test.ts` | Coverage keeps missing costs unknown, validates exact proof/credit identity, reverses slices, protects reserves, separates card capture from bank settlement, and recovers uncertain checkout creation. Provider and bank payloads are fixtures. |
| Settings: saved configuration and readiness versus verified availability | Existing settings and connection projections | `src/__tests__/commercial-read-projections.test.ts`, `dashboard-landmarks.test.ts`, `sales-dashboard.test.ts` | Fixture storage and adapter responses only. No current external account readiness has been verified. |

## Evidence semantics checked in source/tests

- A portfolio read returns `profit: null` with `reason: "missing_costs"`; it does
  not fill in an estimated cost (`command-centre-reads.test.ts`).
- Portfolio finance only accepts an exact owner, currency, credit set, amount,
  destination and timestamp proof. A missing cost blocks profit verification;
  a reversal removes paid credit while preserving the recorded deadline state
  (`portfolio-finance.test.ts`).
- A merchant capture is distinct from a confirmed bank deposit, and a lost
  checkout-create response is reconciled under the original identity
  (`onlinepay.test.ts`, `customer-onlinepay.test.ts`).
- Job projections retain last-confirmed scoped evidence when optional sources
  become unavailable and keep uncommitted drafts distinct from committed output
  (`job-execution-evidence.test.ts`).
- An unconfigured commercial projection is empty and read-only; read-only growth
  and draft review do not upgrade the backing stores
  (`commercial-proof-projection.test.ts`, `commercial-read-projections.test.ts`).

## Not established by this fixture audit

No claim is made that all visible Home, Business Home, Jobs, Live, Inbox, Finance
and Settings interactions satisfy Issue #367. This lane does not exercise the
normal routes in both themes, Chromium and WebKit, narrow and desktop layouts,
keyboard/focus, reduced motion, or reload. It does not verify current live
provider configuration, customer obligations, a real bank receipt, verified
payout, or external recovery. Those remain unverified pending the integrated
surface/device matrix and separately authorized observations.

## Commands and outcomes

Runtime: Node `22.24.0`, pnpm `10.28.1`. The isolated fixture/browser downloads
were kept under `/tmp`.

- `pnpm exec vitest run src/__tests__/commercial-proof-projection.test.ts src/__tests__/commercial-read-projections.test.ts src/__tests__/command-centre-reads.test.ts src/__tests__/job-execution-evidence.test.ts src/__tests__/portfolio-finance.test.ts src/__tests__/manual-finance.test.ts src/__tests__/onlinepay.test.ts src/__tests__/customer-onlinepay.test.ts src/__tests__/sales-dashboard.test.ts` — **9 files, 41 tests passed**. First attempt had 38 passing and 3 browser tests blocked by absent Playwright Chromium; after installing the pinned Playwright Chromium under `/tmp`, the same command passed all 41.
- `pnpm typecheck` — completed with no diagnostics.
- `pnpm build` — completed workspace island build, root TypeScript compile and CLI package build with no diagnostics.

The test run is local fixture evidence only. It is not the full UI acceptance
matrix required by Issue #367.
