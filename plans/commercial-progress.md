# Archipelago commercial progress

**Current unit: 01, Business readiness.** Follow the approved [GitHub implementation dependencies](https://github.com/judahrumende/Mako/issues/68) across 73 tickets. The [build pack](archipelago-build-prompts.md) gives background for each unit. No operating mode has live clearance. The biggest unknown is whether a reachable distributor will pay AUD 299 for checked exceptions rather than use an existing spreadsheet or inventory system.

### [#133](https://github.com/judahrumende/Mako/issues/133) · Paired execution handover

2026-12-18 · Local paired-host protocol uses a single private SQLite
coordinator, authenticated single-use invitations and an encrypted transfer
bundle. Execution locks hold the authority record during work. Quiescing
requires those locks to drain, and transfer revokes the source before the
verified target can activate. The target stays paused until explicitly resumed.
Rollback requires a fresh verified transfer and reconciled intervening work.

Implementation and commands are documented in
[host handover](../docs/agents/host-handover.md). Disposable tests cover
successful transfer, a lost acknowledgement, unavailable coordinator, active
execution, stale Continue, tampering, copied identity, cancellation and
rollback. Node 22 typecheck and workspace build passed. The local coordinator
does not provide secure physical remote transport. The isolated listener now
reconnects the original AI, Business tools, Brave and Gmail identities. Local
fixtures exercise original identity rejection, approval, paid search and inbox
verification, Sales retention and activation. A failed paid check can leave
an unresolved reservation and block activation. Agent inbox history, legacy
provider keys and OnlinePay data block export until a verified migration is
available. No live host, provider, payment or customer action was used.

### [#134](https://github.com/judahrumende/Mako/issues/134) · Guided Autopilot launch

2026-12-18 · The existing four-stage setup now offers starting fund and
operating policy selections, reviews the exact confirmed mandate, and displays
the cumulative payout priority and maximum starting-fund exposure. Launch
requires current AI access evidence, an effective mandate with research and
OpenAI authority, a nonzero fleet USD ceiling, saved funds and the reviewed
mandate revision. Zero starting funds remain valid. Saved connections can be
checked explicitly without exposing their keys. Bank details can be reviewed
and reconfirmed without retyping. Bank settlement remains manual and a bank
route needs no merchant account. Missing identity and adviser evidence are
shown as outstanding work.

Changed `src/dashboard/autopilot-launch.ts`, the agent and connection routes,
OpenAI session handling, owner setup and mandate controls, and the dashboard
and owner setup tests. The focused API test covers absent, changed and stale
authority or evidence, and verifies one Chief and one initial review.
The owner journey covers selection, zero, draft secrecy, explicit confirmation,
manual bank review and lost-response recovery. The commercial readiness suite
covers bank-only manual settlement and blocked unattended operation.
No live provider, payment or customer action was performed. The initial review
still requires actual provider access at dispatch. Live commercial readiness
remains unverified.

Verification uses Node 22, `pnpm typecheck`, `pnpm build:workspace`,
`pnpm exec vitest run src/__tests__/dashboard-server.test.ts src/__tests__/owner-setup.test.ts src/__tests__/commercial-readiness.test.ts`,
and `PLAYWRIGHT_ENGINE=webkit` for the owner journey. The disposable Cloud
matrix passed 520 cases each in Chromium and WebKit with no layout errors
or recorded console errors. The tour reference was inspected locally.

### [#115](https://github.com/judahrumende/Mako/issues/115) · Commercial strategy review

2026-12-18 · The existing growth service now records local weekly and monthly
reviews at UTC calendar boundaries. A changed binding constraint can produce a
new review within the period. Repeated ticks with the same decision reuse its
identity. Reviews recommend one bounded preparation action with evidence,
estimated preparation cost, deadline, stop rule, uncertainty and a lower-ranked
alternative. Current strategy is also available through `growth_status`.
Reversed receipts, incomplete economics, outstanding obligations, unavailable
funding, lost-sale evidence and non-positive contribution change the recommendation.
The review grants no authority for offers, spending or recruitment.

Changed `src/commerce/strategy-review.ts`, `src/commerce/growth-service.ts` and
`src/__tests__/commercial-strategy.test.ts`. Node 22 passed the four new service
tests, `pnpm typecheck`, `pnpm build:workspace` and the growth review, growth
policy, customer records and commercial objectives suites (122 tests).
The workspace build followed `npm ci --legacy-peer-deps --prefix design-reference/library/react/checkout`.
Fixture receipts and costs establish local behavior only. Live demand, paid
delivery and operating profit remain unverified. Historical reversals remain
visible and require review before expansion. Next unit follows the dependency
register after local integration and review.

### [#114](https://github.com/judahrumende/Mako/issues/114) · Ambitious revenue gap

2026-12-18 · Local implementation. Finance Goals shows the fixed AUD 10 million
month-one ambition using the payout launch clock, paid and accepted revenue
after GST, current permissioned AUD offers, host dispatch slots and the pace
still required. The observed-rate scenario requires at least three days and
payments on two distinct days. It excludes quotes and stops at the deadline.
The AUD 299, 20,000 and 49,100 volume scenarios use the assumed 2% conversion
from [#51](https://github.com/judahrumende/Mako/issues/51); those prices and
conversion assumptions have no verified repeat demand. A bounded permissioned
buyer test is the recommended next step. The report grants no spending
authority and leaves the existing payout and reserve gates unchanged.

Disposable checks cover paid acceptance, unaccepted receipts, reversal,
missed deadline, current and expired offers, duplicate organisations and
currency separation. Run `pnpm exec vitest run src/__tests__/ambitious-revenue-gap.test.ts src/__tests__/eligible-surplus.test.ts src/__tests__/strict-revenue.test.ts`
and `pnpm typecheck` under Node 22. No live buyer, payment, or spending
activity was performed. Delivery capacity and demand remain unverified.

The merged local checks passed 10 tests across the gap, eligible surplus,
USD goals and refund suites. The workspace build passed after
`npm ci --legacy-peer-deps --prefix design-reference/library/react/checkout`.
Finance Goals rendered in Chromium and WebKit with explicit light and dark
theme assertions at 390 px. The Chromium Cloud matrix passed 520 cases.
WebKit completed 520 layout cases without overflow or sky failures and
exited with 105 repeated CSP stylesheet console messages across routes,
including fresh Home. Its clean-console check remains unresolved.

### #80 · Eligible surplus, local service verification

The existing growth ledger and payout calendar remain the allocation authority.
The disposable service test covers AUD 4,000 and AUD 20,000 at month one,
unaccepted receipts, verified minimum receipt, a settled expense, replay,
a lower growth cap, insufficient remaining funds and reversals. At AUD 20,000
the allocation is AUD 15,000 Owner, AUD 3,000 growth and AUD 2,000 reserve.
The AUD 300 expense leaves AUD 2,700 growth, and lowering the cap to 10%
leaves AUD 700. A returned payout or reversed receipt blocks further growth.
These are fixture results. No bank transfers or live spending were performed.
Run `pnpm exec vitest run src/__tests__/eligible-surplus.test.ts` under Node 22.

## Execution rules

These rules bind every subsequent unit.

1. Run grill-with-docs first. Read repository instructions, glossary, relevant decisions, the tracker and the actual implementation. Resolve factual questions through inspection; ask for consequential owner decisions and wait. Preserve accepted decisions. Flag conflicts. Document agreed terms and durable decisions. Then implement the scoped unit, not just a plan. Reuse existing modules and prove existing behavior before adding code. Respect local uncommitted changes.
2. Verify prerequisites. Mark the unit in progress. Work only in this repository and disposable local fixtures. Never use live credentials or customer data, send real communications, create live accounts or invoices, spend, move money, deploy, publish, push or change financial permissions. Any such action needs separate explicit authorization for that exact action. An interview answer is not live authorization. Never record invented demand, consent, receipts, delivery, profit or test success as real.
3. Keep private and public surfaces separate. Preserve business isolation, owner consent, spending caps, protected reserves, payment settlement, reversal checks, duplicate-safe recovery and backup exclusions. Use existing migrations and test restart and replay where relevant. No fake production data, silent fallback to paid work or retries of uncertain external effects.
4. Use Node 22, pnpm and the repository's existing checks. Run targeted behavior tests and pnpm typecheck for application changes. For UI follow AGENTS.md, DESIGN.md and ANIMATION.md, inspect the live Cloud reference, reuse real components, rebuild affected assets and run the required Chromium/WebKit checks in both themes. Cover narrow layout, keyboard, reduced motion, empty, loaded, stale and error states. For settlement or report queue changes read the report-order-pay-gate skill and run its invariant checks.
5. Before claiming completion exercise the normal entry point and at least one failure case. Record changed paths, commands, results, unresolved risks and next unit in the tracker. Separate local verification, owner checks and live proof. If blocked, finish independent local work and name the exact blocker. Keep the tracker free of secrets and private customer information.

## PRD #158 · Local implementation reviewed on commercial68/integrated-dec17

[Scope and acceptance](https://github.com/judahrumende/Mako/issues/158) · [Implementation, checks and open limits](../docs/agents/isolated-browser.md)

2026-12-18 · The local browser, viewer, mail gateway, account tools, reconnect handling and operating ledger are implemented across the 30 planned slices. Source is in `src/browser`, `src/agent`, `src/integrations`, `src/dashboard`, `src/operating-expense*` and `infrastructure/agent-mail`. The guide maps each group to evidence.

- Node 22 typecheck and workspace build passed. The full working-tree run passed 1,438 tests. The opt-in public read passed separately with Chromium and WebKit. The 256 report payment traces and related checkout tests passed.
- Cloud verified 520 layouts per engine. WebKit screenshot injection triggered a CSP warning. Separate layout-only verification and a test-only capture run allowing the empty stylesheet hash passed. The normal dashboard policy remains unchanged.
### Follow-up verification on 2026-12-18

- The native launcher now prepares a mount-free Colima VM. The isolated Chromium profile survives graceful shutdown and reopening. A second agent saw only the signed-out fixture. The capacity script observed 206–245 MiB container memory on a 16 GiB host, excluding VM overhead. Keep one browser slot on the unmeasured 8 GB Mac mini.
- With no Cloudflare domain, Settings now offers an optional receive-only hosted connection. A temporary Keychain round trip, Worker/D1 routing simulation and hosted provider fixtures passed. Live delivery still needs an authorised provider. Finance uses manual bank transfers and retains the reservation until statement reconciliation.
- Home and the agent viewer report verification. The site must clear its own check. No real account creation, outbound message, deployment, purchase or payment occurred.
- The attached checkout passed the build, startup doctor, 15 Docker and dashboard checks and 17 mailbox, setup and isolation checks. Chromium and WebKit each displayed the public Playwright demo via Node 22 with tsx. Each engine passed 520 layout checks with the WebKit screenshot caveat above. The separate WebKit run passed seven viewer, public browsing and expense checks.
- The integrated working tree passed typecheck. Its full run passed 1,446 tests and skipped the opt-in public check covered separately. One sign-in draft assertion ran before the returned model picker was confirmed. The test now waits for the connected model before checking the restored draft. Two targeted reruns passed. No production change to sign-in was made.

## Owner decisions, 2026-12-17

These browser and inbox decisions supersede the manual reconnection requirement in rounds 3 and 4 below. They describe intended behaviour. Live services remain unverified.

- Automatically resume eligible work after reconnection. Check independent pauses, current authority, available funds and the last verified outcome first. An interrupted submission must be reconciled before any retry. Never reassign an agent's account because a lock expired.
- Use Autopilot Mail for persistent agent inboxes with Cloudflare for inbound mail. Keep existing fleet sales conversations in their original mailbox. Prefer suitable free and open-source services. No automatic paid upgrades.
- Include every operating expense in the monthly cost accounting, including model usage, domains, email, infrastructure, third-party services, fees and renewals. Aim to fund necessary paid services from settled earnings. Keep pending costs separate from confirmed payments. Existing payout minimums, reserves, spending limits and approval requirements remain in force.
- Calculate the Owner payout before deducting new operating expenses. Show the unpaid cumulative minimum and extra share separately. Count verified payouts once across milestones. Keep existing liabilities and required reserves protected. Report any unmet target without inventing income or marking an allocation as paid.
- Start with the explicitly configured initial funds, including zero. Prefer free options. The Chief manages renewals and cost reductions within existing authority. If an expense lacks funding, hold the affected action and present one outstanding request on the next dashboard visit with the cost, available amount and gap. Continue eligible independent work. No automatic personal top-up, borrowing or increase to spending authority.
- Finance should show monthly income and expenses, reconciled profit, renewals, operating funds, calculated and confirmed Owner payouts, estimated days funded and the share of expenses covered by earnings. Keep unknown amounts distinct from zero.
- Keep each agent's files private to its workspace. Stream the active tab on demand. Keep lightweight action history and default screenshot retention to off. Teaching is optional and requires an explicit start.

## Owner decisions, 2026-12-13

The Owner accepted [Set the limits of the one-time operating mandate](https://github.com/judahrumende/Mako/issues/54#issuecomment-7665710564). The decision defines future product behaviour. Existing approvals remain in force.

### Round 5 · Interview complete

The Owner accepted the production test boundaries and authorised GitHub planning issues and research-only branches. All 18 decisions on the [Wayfinder map](https://github.com/judahrumende/Mako/issues/49) are closed. The [parent specification](https://github.com/judahrumende/Mako/issues/68) is ready for ticket breakdown, starting with read-only Business readiness. This permission excludes application pushes and live operations.

The [isolated study](../artifacts/wayfinder/index.html) covers setup, Team inspection and reconnection. Chromium and WebKit passed at 390 and 1280 px. See [capacity evidence](https://github.com/judahrumende/Mako/issues/58) before scaling. Profile-only reads and full activity reads have different costs. Neither test demonstrates 5,000 concurrent Workers.

- Promote the original Chief in place. Give each new Chief its operating knowledge and give the Principal access to every Chief's operational memory. Keep management exclusive. See ADR 0002.
- The team Chief must defend a Worker before removal. The Principal adjudicates. Business closure and Worker Retirement are separate decisions. This supersedes unilateral removal in earlier rounds.
- The Principal researches opportunities, plans against the ambitious revenue target and can create a dedicated Team with its own Chief within the shared mandate. Independently verify outcomes. Measure overload before expansion, estimate upgrade needs and support guided migration with one active host.
- Show operating state in Home and supporting evidence in Live. Preserve separate reasons for interruption. Unit 01 reports capabilities without changing dispatch authority.

### Round 4 · Management capacity and Owner visibility

- Keep the hierarchy behind a simple Owner view. Pin the main Chief; when multiple teams form, pin the Principal Chief of Staff. Organise Agents into **Chiefs of Staff** and **Teams**. Each team shows its managing Chief, members, progress and current impediments. Keep the chain of responsibility inspectable without requiring the Owner to manage it.
- Add management capacity when supervision becomes unsustainable or too many direct reports reduce speed or quality. Do not split solely at a fixed headcount. At the second team, establish one Principal over the team Chiefs. No Worker is shared. See ADR 0002.
- Target 1 identity at launch, then 25, 100, 250, 500, 1,000, 2,000, 3,000, 4,000 and 5,000 on days 1, 3, 5, 7, 10, 14, 18, 22 and 26 respectively, including Chiefs. Resource, work and funding checks take precedence. Limit concurrency independently. After safe throttling and recovery, notify the Owner on Home and Live if the laptop is the bottleneck. The Owner chooses a Mac mini or server. Do not purchase or migrate automatically.
- Assess roles using initial weights of 30% economic contribution, 25% quality, 15% completion, 15% cost efficiency, 10% reliability and 5% useful learning. Adapt by role. Insufficient assignments are not poor performance. The managing Chief reviews evidence, attempts improvement or reassignment, stops new work, resolves or transfers obligations and retires persistent underperformers. Supervising Chiefs can replace team Chiefs with an exclusive handover. Retain financial and customer history.
- Protect the next cumulative payout milestone before discretionary reinvestment. Prior verified payouts count once, including overpayments toward later goals. Continue only permitted essential operating costs while below the protected minimum. Prioritise credible high-value opportunities across business models.
- Reconnection requires **Continue** in the macOS notification, Home or Live. Revalidate permissions, funds and uncertain effects; never override a separate pause. This is the agreed exception to unattended operation.

### Round 3 · Growth, protected payouts and connectivity

These are target requirements, not claims about the shipped application or permission for live actions.

- Prioritise the ambitious AUD 10 million first-month business revenue objective across multiple businesses. Track actual results independently of forecasts. Preserve cumulative Owner payout minimums of AUD 1,000 by week one, 10,000 by month one, 100,000 by month six and 1,000,000 by year one. Earlier verified payouts count once. Preserve separate USD goals and balances.
- Cover obligations, delivery costs and required reserves first. Require actual confirmed payout of the applicable minimum to the verified receiving account before reinvesting eligible earnings. No borrowing, deposits, unsettled payments or new personal funds for reinvestment. Proposed setup defaults accepted for surplus: 50% additional Owner payout, at most 30% growth and 20% additional reserve. Do not alter an existing lower cap. No transfer is authorized by these design decisions.
- Grow gradually to 5,000 persistent agent identities **before the first monthly deadline**, superseding Round 2's launch wording. Adopt the proposed department distribution as an adjustable starting mix. Separate headcount from funded concurrent execution. Report actual counts and shortfalls. Create an additional Chief when capacity is insufficient, with exclusive Worker management per ADR 0002. The managing Chief decides removal for poor economic performance. Resolve safe retirement semantics before implementation.
- Tap-through Connect, Invest, Goals and Launch, retaining capability setup, initial authority review and no required typing in Archipelago. Live and Home should show actual team, revenue, spending, payout, capacity, health and recovery evidence; report unresolved problems after safe remedies.
- Laptop first. On connection loss pause online work, keep safe offline work going, and show a native Mac notification with **Continue** when connectivity returns. Require explicit resume rather than automatic dispatch. This is an exception to the earlier zero-intervention goal. Keep independent fleet pause, authorization checks and uncertain-effect reconciliation intact. Design for an optional secondary host with exclusive execution authority, without provisioning one.

### Round 2 · Unattended operation

- Setup must be possible without typing in Archipelago. Use selectable policies, saved connections and explicit confirmation of actual limits. Identify any external provider steps that cannot support this. No implicit consent.
- Design for the Chief to select and stop opportunities, find customers independently, manage permitted conversations and quotes, recruit and retire Workers, manage bounded expenses and handle delivery under setup authority. Owner observation is optional. Preserve existing per-action gates until approved alternatives are available. No change to live authority.
- Verify payment and settlement automatically for unattended routes. Reinvestment is earnings-only and subordinate to the Owner payout minimum. Never fund it with deposits, the protected minimum, unsettled receipts or debt. Confirm payout timing, eligible surplus, evidence and shortfall handling before implementing. The first-month example is AUD 10,000 to the Owner. The separate aspiration of nearly 10 million in month one is not a forecast or spending mandate.
- Target roughly 5,000 agents at launch. Resolve identity, activation, laptop capacity and cost before provisioning. The prior single-Chief baseline is a test starting point, not the requested final fleet size.
- Recover locally where possible, isolate failures, continue independent work and surface persistent problems with remedies on Home and Live after safe recovery options are exhausted. Never retry uncertain effects blindly. Support internet loss on the laptop. Confirm whether an independent host is required during prolonged outages.
- Prefer opportunities that can operate without Owner participation. Verify seven days of unattended operation and thirty days of profitable activity with actual evidence; local tests alone cannot establish either.

### Baseline decisions

- The target across all 29 units is **Unattended operation**. Setup is the Owner's only required participation. Observation, pause and intervention are optional. A required introduction, manual receipt confirmation, draft approval, renewal, reconciliation or routine exception review after setup fails the unattended test. This supersedes the earlier expectation of ongoing Owner decisions as the target experience. Existing approval requirements still apply until an alternative has been explicitly authorized and verified. Do not equate stalled work with successful automation.
- Preserve existing capabilities and prioritise a complete supplier order before expansion. Use the build pack sequence, recommended defaults, the GitHub parent/sub-issue workflow, isolated local commits on `live-30`, and separate standards and spec reviews. Preserve unrelated work. External publication and live operations still require separate permission.
- For unit 01, evaluate runtime state currently, spending before each financial action, settlement before work and delivery, and contact authority before each communication. Require recent verified provider and inbox evidence. Revalidate bank details every 90 days and identity and policies every 180 days or sooner on change. A manual-only recheck is an unattended blocker, not automatic renewal of evidence.

- Start with one Chief of Staff and a fleet-level supplier audit. A Worker is optional. Credit an assigned order once without transferring settlement, the customer relationship or wider permissions. See [ADR 0001](../docs/adr/0001-fleet-level-supplier-audit.md) and the [single glossary](../GLOSSARY.md).
- Owner introductions are optional, superseded as a dependency by Round 2. Source willing buyers independently. No introduction or permission is established. Distinguish lack of reach from rejection of an offer.
- Count the first **Accepted sale** once per independent paying organisation. Require exact agreement, active matching settlement, verified delivery and explicit buyer acceptance. A refund or reversal removes qualification while preserving history. Report contribution independently as positive, zero, negative or unknown. A loss can establish willingness to pay but cannot justify expansion.
- AUD 299 is a price hypothesis. No price commitment, pilot start, allowance, time budget, business identity or live action was approved. Decide those in the indicated units. The AUD 20 starting scenario and AUD 10 reserve illustration do not override saved values.

## Evidence map

Use the [pack](archipelago-build-prompts.md) for scope, order and acceptance cases. Use [AGENTS.md](../AGENTS.md) for architecture, [domain instructions](../docs/agents/domain.md) for terminology and [the Owner contract](../AUTOPILOT-OWNER-EXPERIENCE.md) for setup, Home, observation and pause. Keep the Chief's bounded work separate from subscription text replies. The older plan's fallback language does not grant paid authority.

| Reference | Where to use it | Check against current source |
|---|---|---|
| [Customer growth C1–C7](../CUSTOMER-GROWTH-PLAN.md) | 03/05 offer and evidence, 04/08 acquisition, 09A/B settlement, 12/15 outcomes, 10 economics, 02A/B strategy | USD-only inputs and disconnected card orders are outdated descriptions. |
| [Demand validation D1–D6](../DEMAND-VALIDATION-PLAN.md) | 04/05/16 cohorts and stops, 23B pilot, 23C reviews | Sales already keeps experiments, linked organisations and qualified quotes. Competitor listings and illustrative conversion rates prove no purchases. |
| [Cash-first strategy G1–G6](../REVENUE-GROWTH-STRATEGY.md) | 10/11 capital, 13 allocation, 15 repeat periods, 22 method gates | Keep the one-comparison monitoring month distinct from the metered pilot. Earlier workspace counts are historical. |
| [MCP Sales proposal](../MCP-SALES-PLAN.md) | 01/08/17A connector, reservations and recovery | The SDK adapter exists. Eligibility, prices, actual charges, mailbox delivery and reconciliation need separate provider evidence. |

## Supplier audit trace

1. **Reach is the first commercial failure.** At `/work?view=sales`, an introduction can enter through `add-lead` or an inbound enquiry. A public result cannot supply permission. On the optional discovery branch `src/sales.ts:552` skips disabled search, a missing or blocked test, inadequate managed allowance or an already claimed UTC day. Queries vary by channel. Only the introductions search creates leads directly. No search is needed to record an introduction.
2. **Permission is the first contact gate.** In `/api/sales`, the Owner confirms the recipient and evidence. `qualifySalesLead` checks expiry, suppression and enquiry sender. `claimSalesMail` checks the original mailbox, permission and exact approval. A qualified experimental quote needs purchase context and valid terms. Resolve an uncertain send with `check-sent` before any further action.
3. **Agreement precedes invoicing.** `issueAcceptedInvoice` in `src/dashboard/sales-service.ts` checks identity/GST, Owner confirmation, two approved exports and comparison. `approvedSalesOrder` binds a real reply and fingerprint. Attributed quotes check expiry and matching terms. Standard orders can lack a linked experimental quote. Verify that distinction in 05. `reports.issue` needs receiving details and pins the order and reference. Invoice dispatch has its own approval.
4. **Files can disqualify an otherwise willing buyer.** `src/skills/supplier-export.ts` normalises two columns, checks duplicate SKUs and limits each export to 1,000 rows and 256 KiB for the standard scope. `catalog-report.ts` preserves USD v1, AUD fingerprints and v2 mapped contracts. Billing is AUD. Declared supplier, currency and comparable units need confirmation. `src/orders.ts` rejects a computed artifact above 64 KiB even when row counts fit. Test this boundary before promising delivery.
5. **Cash releases work.** Manual bank confirmation records matching evidence. `src/orders.ts` checks active payment inside `enqueue`, using the invoice key and saved Job ID. An invoice, short payment or card capture cannot release work. A reversal invalidates eligibility. The deterministic comparison can exist before settlement, but the paid Job cannot start on that basis.
6. **Delivery and acceptance differ.** `prepareDelivery` checks active payment, successful Job and exact pinned output. `draftSalesDelivery` binds the recipient and order. The approved send rechecks payment. Record the provider receipt, reconcile an uncertain effect in the original mailbox and review any sent-but-unrecorded result. Corrections and buyer feedback live in `sales-orders.ts`. Growth records accepted work separately. A sent message proves neither receipt by the buyer nor satisfaction.
7. **Reconcile once.** `src/commerce/growth-service.ts` joins accepted work, active receipts and allocations. `growth-accounting.ts` calculates contribution with cost evidence. The USD `commercial-pilot.ts` ledger is separate. Home still reports Profit unavailable. Check completeness, conversion and shared costs before asserting an order result or Profit.

## Unit register

Read down in pack order. Dependencies require passed checks, not a completed interview. Only 01 is runnable now. **Waiting** means prerequisites remain open. **Deferred** also needs a business justification. Existing capability is source evidence unless the run log says it passed. The Owner column lists pending choices or checks unless marked settled.

Paths are relative to `src/` unless prefixed `../`. For each check name run `pnpm exec vitest run src/__tests__/NAME.test.ts` with NAME replaced by the listed stem. Multiple files can share a command. **Base** runs both baseline files below. **Gate** runs `report-order-pay-gate` plus the skill checks. **UI** adds the browser commands below. These are starting checks. Add the pack's missing cases before closing a row.

| Unit | Requires | Status and current evidence | Owner decision or check | Responsible files | Checks and remaining blocker |
|---|---|---|---|---|---|
| 00 Baseline | None | Complete locally, see run log | Settled above | `../plans/commercial-progress.md`, `../GLOSSARY.md`, ADR 0001 | Base, typecheck. No live proof. |
| 01 Business readiness | 00 | [Diagnostics](https://github.com/judahrumende/Mako/issues/69) verified locally. [Connection health](https://github.com/judahrumende/Mako/issues/70) next, then [commercial assessment](https://github.com/judahrumende/Mako/issues/71). | Freshness settled in Round 1. | `dashboard/job-routes.ts`, `dashboard/public/workspace-home.js`, `inference/provider-capabilities.ts`, `supervisor.ts` | `scripts/verify-owner-home.mjs`, `chatgpt-plan`, UI. Prove a blocked fleet and bank-only recovery without paid probes. |
| 20 Customer data | 01 | Waiting. File provenance and backup allowlist exist | Retention and access policy, host recovery | `conversations/delegation-records.ts`, `agent/ordinary-mail-authority.ts`, `../scripts/backup-restore.mjs` | `conversation-files`, `delegated-files`. Prove cross-customer denial, safe restore and deletion preview. |
| 21 Australian trading | 01, 20 | Waiting. Identity and GST invoice text exist | Identity, GST, terms and adviser review | `manual-finance.ts`, `sales-orders.ts`, `sales.ts` | `manual-finance`, `sales-dashboard`. Missing full policy version and acceptance trail. Legal applicability unverified. |
| 11 Spending controls | 01 | Waiting. Model caps, reservations and growth limits exist | Confirm ceilings and pause expectations without raising limits | `inference/approved-model-spending.ts`, `state/provider-usage.ts`, `integrations/business-sales.ts`, `growth-policy.ts` | `approved-model-spending`, `provider-usage`, `growth-capital-hardening`. Prove competing claims, unknown costs and period cutoffs. |
| 03 Supplier audit | 20, 21, 11 | Waiting. Comparison, mapped contracts and reduced scopes exist | Confirm offer version, units, price, deadline and remedies | `skills/supplier-export.ts`, `skills/catalog-report.ts`, `sales-store.ts`, `dashboard/commercial-work.ts` | `commercial-work`, `sales-demand`. Prove independent totals, rejection limits and synthetic sample isolation. |
| 05 Customer pipeline | 03 | Waiting. Linked organisations, replies and quote attribution exist | Confirm exceptions, revisions and loss rules | `sales.ts`, `sales-store.ts`, `sales-demand.ts`, `sales-orders.ts`, `dashboard/sales-service.ts` | `sales-demand`, `sales-dashboard`, UI. Prove exact agreed revision, expiry and history across contacts. |
| 08 Business inbox | 05 | Waiting. Managed inbox, legacy mail and uncertain-send recovery exist | Sender identity and permitted follow-up | `integrations/business-mcp.ts`, `integrations/business-sales.ts`, `sales-mail.ts`, `dashboard/sales-service.ts` | `business-mcp-sales`, `business-sales-state`, `ordinary-mail-send`. Verify bounce, attachment safety and restart. DNS and provider delivery unproved. |
| 09A Direct bank | 03, 05, 08, 11 | Waiting. Exact settlement and queue gate passed locally | Confirm receiving route and exception handling | `orders.ts`, `order-operations.ts`, `manual-finance.ts`, `sales-orders.ts` | Gate, `orders`, `manual-finance`. Verify partial, excess, conflicting receipts, refund and reversal after queue. |
| 12 Delivery | 09A, 08 | Waiting. Pinned output, delivery and correction drafts exist | Confirm quality criteria, deadline and correction process | `orders.ts`, `skills/catalog-report.ts`, `sales-orders.ts`, `dashboard/sales-service.ts` | Gate, `orders`, `business-mcp-sales`. Inspect exports, wrong totals, changed inputs and reversed drafts. |
| 10 Financial truth | 11, 09A, 12 | Waiting. Growth contribution exists. Home lacks complete Profit | Confirm labour valuation, FX evidence and cost allocation | `growth-accounting.ts`, `growth-cost-sources.ts`, `commercial-pilot.ts`, `dashboard/public/workspace-finance.js` | `growth-capital-hardening`, `manual-finance`, UI. Reconcile one order across Home, Finance and export, including unknown costs. |
| 23A Local order | 01, 20, 21, 11, 03, 05, 08, 09A, 12, 10 | Waiting. Existing Sales fixture covers part of the journey | Review redacted evidence | `../scripts/verification-fixture.mjs`, `dashboard/sales-service.ts`, `commerce/growth-service.ts` | Base, Gate, UI. Missing complete fresh-fleet rehearsal with failures, restart and contribution. |
| 04 Acquisition | 05, 08, 11, 23A | Waiting. Channel queries and daily claim exist | Independent sourcing required. Confirm eligible audience and actual route | `sales.ts`, `sales-demand.ts`, `dashboard/public/workspace-sales.js` | `sales-demand`, `business-mcp-sales`, UI. Verify ranking, duplicates, suppression and no-permission stop. |
| 06 Public enquiry | 03, 05, 20, 21, 04 | Waiting. No isolated public offer intake identified | Approve preview content and contact choices | `dashboard/page-routes.ts`, `dashboard/sales-service.ts`, `sales.ts` are private boundaries | `sales-dashboard`, UI. Add isolated local intake checks, duplicate retry and denied admin access. |
| 02A Daily Chief | 01, 04, 05, 08, 10, 11, 23A | Waiting. Scheduler and deterministic growth review exist | Confirm priorities and stop rules | `supervisor.ts`, `state/jobs.ts`, `commerce/growth-service.ts`, `business-playbook.ts` | `jobs`, `growth-review`. Prove paid obligations first, concurrent ticks and idle stop. |
| 18 Notifications | 02A, 10 | Waiting. Notification history and review links exist | Quiet hours and preview preferences | `dashboard/workspace-notifications.ts`, `dashboard/public/workspace-notification-centre.js` | `workspace-notifications`, UI. Missing reconciled daily brief and stopped-process coverage. |
| 17A Local recovery | 02A, 18, 23A | Waiting. Ticket #131 recovery and pause paths pass local service fixtures; host restoration and full handover remain open. | Recovery objectives and reconnection responsibility | `supervisor.ts`, `dispatch-lock.ts`, `../scripts/archipelago.sh`, `../scripts/backup-restore.mjs` | `jobs`, `provider-usage`, `business-sales-state`. Drill crash, restore, pause persistence and uncertain effects. |
| 23B Pilot preparation | 23A, 04, 06, 02A, 18, 17A | Waiting. Demand history exists. Preparation only | Confirm one segment, actual limits and stops before any separate live decision | `sales-demand.ts`, `sales-orders.ts`, `commerce/growth-service.ts` | Base, `sales-demand`. Rehearse 14 days locally including no buyer, refusal and dispute. Keep real outcome open. |
| 19 Owner experience | 01, 02A, 10, 18, 23B rehearsal | Waiting. Home, Live and Agents exist | Review decision flow and evidence | `dashboard/public/workspace-home.js`, `dashboard/public/workspace-agents.js`, `jobs/job-execution-evidence.ts` | `workspace-activity`, UI, `node --import tsx scripts/record-motion.mjs`. Check stale, loss and offline views. |
| 14 Verified memory | 05, 12, 20, 02A | Waiting. Scoped history retrieval exists | Retention and correction authority | `conversations/conversation-memory.ts`, `conversations/work-sessions.ts`, `conversations/delegation-records.ts` | `conversation-memory`, `delegation-records`. Prove supersession, isolation and no authority from recall. |
| 16 Experiments | 04, 05, 10, 14, 23B rehearsal | Waiting. Cohorts, quote stops and history exist | Approve criteria for each new hypothesis | `sales-demand.ts`, `growth-pilots.ts`, `commercial-pilot.ts`, `growth-policy.ts` | `sales-demand`, `growth-pilots`. Verify late adjustments, unique payers and no automatic renewal. |
| 02B Strategy | 02A, 14, 16 | Waiting. Growth recommendations exist | Approve material strategy changes | `commerce/growth-service.ts`, `growth-policy.ts`, `business-playbook.ts` | `growth-review`, `growth-policy`. Prove weekly and monthly decisions use current results once. |
| 17B Always-on | 17A, 18, 20 | Deferred. Local supervisor depends on awake host | Choose host only if availability warrants cost | `supervisor.ts`, `dispatch-lock.ts`, `../scripts/archipelago.sh` | `jobs`, `job-execution-evidence`. Missing independent monitor and duplicate-host rollback rehearsal. |
| 09B Cards | 09A, 10, 12, commercial need | Deferred. Linked checkout, payout allocations and adjustments exist | Confirm buyer need and merchant eligibility | `dashboard/onlinepay.ts`, `card-settlement.ts`, `payment-evidence.ts`, `sales-orders.ts` | Gate, `onlinepay`, `manual-finance`. Prove net batch settlement, fees, chargebacks and no duplicate proceeds. |
| 07 Portal | 06, 20, 05, 09A, 12 | Local pilot verified. Owner lifted the deferral for a single-order fixture pilot only | Single-use link and code to verified buyer inbox. Live identity and delivery remain unapproved | `customer-intake.ts`, `dashboard/customer-intake-routes.ts`, `customer-records.ts` | `customer-intake`, typecheck, workspace build. Two buyers, expiry, revocation, restart, interrupted upload and reversal. Cards optional. |
| 15 Repeat business | 05, 08, 10, 12 | Waiting for demand. Fresh paid monitoring and feedback exist | Confirm repeat scope, cadence and permission | `sales-orders.ts`, `sales-store.ts`, `growth-pilots.ts` | `business-mcp-sales`, `growth-pilots`. Verify lapse, renewal, cancellation and fresh files. Portal optional. |
| 13 Workers | 02B, 10, 12, 17A | Waiting for capacity evidence. Allocation and lineage exist | Approve only justified recruitment. Order-only credit settled | `worker-approval.ts`, `conversations/delegation-service.ts`, `agent/background-subagents.ts`, `dispatch-lock.ts` | `growth-worker-authority`, `automatic-delegation`, `background-subagents`. Prove bounded reassignment and no double credit. |
| 22 Opportunities | 16, 02B, first-offer evidence | Waiting. Method catalog and growth gates exist | Select at most one justified experiment | `business-playbook-catalog.ts`, `business-playbook.ts`, `growth-policy.ts` | `business-playbook`, `growth-policy`. Compare alternatives using costs, access and actual demand. |
| 23C Final assessment | 23A, 23B, 17A, 19, 02B, enabled options verified | Local assessment implemented; live evidence remains unavailable | Separate decisions on supervised selling, unattended work and expansion | This register, `../scripts/verify-cloud.mjs`, `../scripts/verify-dashboard-audit.mjs`, 23A rehearsal | Base, Gate, UI, affected suites, restore and isolation drills. Need real repeat sales, 7 reliable days and 30 profitable days. Review economics at 3 independent buyers and repeatability at 10. |

## Verification commands

Use Node 22 and disposable homes. On this Mac run `export PATH=/opt/homebrew/opt/node@22/bin:$PATH`. For UI, follow the current [Cloud instructions](../AGENTS.md), [design](../DESIGN.md) and [motion checks](../ANIMATION.md). Run both engines in both themes and verify the affected route. The dashboard audit must cover fresh and populated fixtures.

```sh
pnpm build:workspace
node --import tsx scripts/verify-cloud.mjs
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-cloud.mjs
node --import tsx scripts/verify-dashboard-audit.mjs
```

## Run log

### [#125](https://github.com/judahrumende/Mako/issues/125) · Dedicated Business allocation and closure

2026-12-18 · Locally implemented and verified with disposable fixtures.
`src/commerce/business-allocation.ts` records the compared alternatives,
incremental cost, demand and management evidence, closure criteria, and
individual Worker decisions. `src/commerce/growth-service.ts` uses current
reconciled strategy and paid demand, available growth funds and existing
exclusive Team ownership. The supplier audit remains a fleet offer.
Allocation queues a bounded Team capacity review and grants no spending or
customer authority. Closure waits for financial and customer obligations and
checks each Worker's current responsibility or separately completed retirement.
Allocation and closure events remain in the finance history.

Node 22 typecheck passed. The business allocation, commercial strategy and
Worker retirement suites passed 10 tests. The allocation fixture also checks
unfunded demand, excess cost, open financial holds, stale Worker decisions and
reassignment. The service currently covers the supplier-audit offer and
requires an existing promoted exclusive Team. Incremental cost and management
evidence are recorded estimates and explanations. Actual spending remains
subject to separate controls. No live customer, provider or payment action
was performed.

Business readiness diagnostics: local commits `8a7198a` and `41cff81`. Build, typecheck, Home, dashboard audit and Cloud checks passed in Chromium and WebKit. Standards review separated dashboard mode from observed supervisor activity. Spec review added real mode selection with a fixture key and an unreadable Chief without Workers. Full suite: 832 passed, 14 failed. [Thirteen cases](https://github.com/judahrumende/Mako/issues/142) also failed in the pre-change workspace. The remaining retirement case passed in isolation. No live proof.

### 00 · 2026-12-13

- **Local verification.** Node v22.23.5. `pnpm typecheck` passed. `pnpm exec vitest run src/__tests__/{business-mcp-sales,report-order-pay-gate}.test.ts` passed both tests in both files. The first drove `/work?view=sales` and local APIs with fixture providers. It rejected unapproved qualification and send, reconciled an uncertain send, blocked premature delivery, rejected AUD 298 against AUD 299, accepted the exact amount and checked the delivered CSV row. The second checked all four-step combinations of exact payment, short payment, enqueue and reversal. No baseline failures. Neither test establishes full 23A coverage.
- **Working tree.** Inspected existing Cloud, Home, Sales, Finance, Work, instructions and verification changes, generated graph files and the untracked pack. Used the current checkout as baseline. Planning edits only: `plans/commercial-progress.md`, `GLOSSARY.md`, `docs/adr/0001-fleet-level-supplier-audit.md`, `AGENTS.md`. No application change or UI rebuild.
- **Owner checks.** Interview decisions above are settled. Actual identity, permissions, bank details, provider status, limits and buyer access remain unverified.
- **Live proof.** None collected. No claim about present fleet counts, demand, payment, acceptance, contribution, Profit or uptime. The first unresolved commercial risk is permitted access to a buyer who values the service at the proposed price.
- **Next:** 01. Start at `src/dashboard/job-routes.ts:66` and `src/dashboard/public/workspace-home.js`. A `real` mode flag cannot establish readiness to take or fulfil an order.

### #131 · 2026-12-13

- **Local verification.** Node v22.23.5. The new `job-recovery-service.test.ts` covers lost claims, bounded retries, provider 429, timeout after send, overlapping scheduler ticks, duplicate-safe effects, pause persistence, user-visible recovery evidence and offline Chief work. Its paused-dispatch case failed before the fix because `dispatchQueue` returned `["alpha"]` while the fleet was paused. It passed after the dispatcher gate was added. The test-first commit is `3356844`.
- **Local checks.** `pnpm exec vitest run src/__tests__/job-recovery-service.test.ts src/__tests__/dispatch-resources.test.ts src/__tests__/jobs.test.ts` passed 48 tests. `pnpm typecheck` passed. `connectivity.test.ts` passed all 25 tests. Graphify rebuilt the code graph; it reported that `tree_sitter_sql` is not installed, which affects one SQL file and not the changed TypeScript files.
- **Baseline failure.** `workspace-activity.test.ts` has one existing failure in `liveFeed` when it reads a missing `agents/alpha/agent.json`. The same failure reproduces on `integration/commercial-68` at `c97d638`; its other five tests pass.
- **Changed paths.** `src/supervisor.ts` and `src/__tests__/job-recovery-service.test.ts`. The dispatcher now offers no work while the fleet pause is set. Existing worker recovery keeps safe pre-effect retries bounded, rate limits defer the same job, uncertain provider outcomes require review, and competing ticks acquire one worker claim.
- **Owner checks and live proof.** No Owner actions or live effects were used. Fixtures intercepted provider requests locally. The timeout fixture recorded the send before returning a timeout. No real charge or communication was made.
- **Remaining limits.** Competing scheduler ticks were exercised through `dispatchQueue` and `work`; this does not rehearse a second physical host. Full backup restoration and host handover remain open under 17A.

Append each unit's date, status, changed paths, commands and results, Owner checks, live evidence, remaining risks or exact blocker, and next runnable unit here. Update its register row at start and close.

## #123 · Worker performance assessment

Local implementation on the remaining-specs integration line. The responsible
Chief can inspect role and comparable workload evidence through
`assess_worker_performance` or the scoped local performance endpoint. The
endpoint also records improvement and reassignment attempts with review
windows. Assignment checks are fixed before dispatch and verified against the
Worker's actual result. A linked correction can establish useful learning.
Three recent comparable low results are required for a sustained problem.
Isolated misses are monitored and sparse evidence remains insufficient.

The implementation changes `src/worker-performance.ts`,
`src/conversations/delegation-service.ts`, `src/agent/delegation-tools.ts`,
`src/dashboard/agent-routes.ts`, `src/team-ownership.ts` and the agent schema
migrations. Disposable tests cover successful QA, missed and invented
corrections, linked improvement, insufficient evidence, ownership and replay.
Unknown contribution, comparable cost targets and fault attribution remain
unknown where source evidence is unavailable. No retirement, payment or
external operation is authorized by an assessment.

2026-12-18 · Independent review corrections. QA source rows now have to match
the originating Owner's `quality-source` block and a recorded write in the
active Chief job. The service computes totals independently, rejects invalid
corrections before recording a successful result, and permits a bounded
revision of the rejected turn. Historical caller-asserted checks cannot score.
Verified operational deliverables can establish contribution. An optional
Owner-supplied `cost-target` block must match the role and workload; cost
efficiency uses complete, reported OpenRouter usage for the exact Worker job.
Other costs and fault attribution remain unknown without evidence. A numeric
correction establishes prevention in the checked result only.

Node 22 offline frozen install, `pnpm typecheck`, and six focused suites
(worker-quality, worker-performance, team-ownership, automatic-delegation,
delegation-follow-ups and chief-supervision) passed, with 87 tests. Fixtures
cover source mismatch, rejected corrections, verified QA and operations,
reported cost against a target, and linked remediation. No live effects or
financial authority were exercised. Commercial contribution and provider
fault attribution still need independent linked evidence.

### #79 · 2026-12-18

- **Local status.** Calendar and evidence logic implemented against the integrated operating expense ledger. The Chief launch time anchors calendar months, with the earliest capital record used for installations without a Chief. Deadlines are inclusive and month ends clamp to the last UTC day. Cumulative verified credits count once, and returned credits reduce the total.
- **Evidence.** The service accepts statements from a trusted adapter, checks the saved receiving destination and matches business debits to independent Owner credits. Pending debits, returns and legacy manually recorded payouts hold growth. Replays are idempotent. The HTTP manual payout form cannot create verified receipts.
- **Checks.** Node 22: `pnpm typecheck` passed. The focused financial regression run passed 111 tests. The operating expense dashboard tests passed in Chromium and WebKit at 320 px, including light and dark theme checks. The Chromium Cloud matrix passed 520 checks. WebKit completed 520 checks with stylesheet CSP console errors across routes. `pnpm build:workspace` failed because this checkout lacks the checkout showcase dependencies `@phosphor-icons/react`, `motion`, `clsx` and `tailwind-merge`.
- **Limits.** No independent production statement adapter is connected. Legacy manual payout records require independent reconciliation before growth can resume. No real transfer, account access or live verification occurred. The local fixture proves matching and rejection only.
- **Next.** Integrate the independent statement provider under separate authorization and resolve the legacy records before claiming live payout clearance. Continue other eligible local units independently.

### 07 · 2026-12-18

- **Local pilot verified.** Added a separate loopback customer listener, scoped
  single-use invitations, persistent sessions, validated duplicate-safe uploads,
  review requests and verified downloads. The owner can revoke access. See
  [the pilot guide](../docs/agents/customer-intake-pilot.md).
- **Checks.** Node 22: `pnpm exec vitest run src/__tests__/customer-intake.test.ts
  --maxWorkers=1 --minWorkers=1` passed 10 tests, including Chromium and WebKit
  at narrow width in both color schemes. `pnpm typecheck` and
  `pnpm build:workspace` passed. The disposable pilot command started and
  removed its temporary home on interrupt.
- **Limits.** Owner authorization covers local fixture inboxes only. No live
  mail, public hosting, payment or customer data was used. Restore into a new
  home requires a new pilot invitation. Live identity, retention and delivery
  require separate decisions and evidence. Other prerequisites remain tracked
  independently. Continue with the next separately authorized unit.

### #101 · Bank credit and reversal reconciliation · 2026-12-18

- **Local implementation.** `src/bank-reconciliation.ts`, `src/manual-finance.ts`, `src/orders.ts` and `src/order-operations.ts` retain imported statement outcomes and source mode. `src/__tests__/bank-reconciliation.test.ts` exercises the local order command and trusted adapter boundary.
- **Supervised import.** `orders AGENT reconcile-statement FILE` accepts a local JSON array of entries with `kind` (credit or debit), `statementId`, `reference`, `amountCents` and `receivedAt` (Unix milliseconds). A debit also needs `reversesStatementId`. Use `orders AGENT statement-history` to inspect scoped outcomes. Import only bank evidence the Owner has independently checked. Partial, excess, unmatched, duplicate and conflicting entries remain visible and do not release work. An exact matching debit invalidates the payment and blocks further delivery.
- **Unattended boundary.** The service accepts statement identifiers from a trusted `BankStatements` adapter, which must independently read authenticated bank evidence. It checks the AUD currency and saved invoice account fingerprint. No production bank adapter is configured, so unattended settlement remains unavailable in a normal installation. A file import stays supervised on replay.
- **Limits.** No bank account was accessed, no funds moved and no live invoice issued. Partial or excess payments require separate Owner review. Before enabling unattended use, verify the actual bank adapter, account identity, statement completeness and reversal polling.
- **Checks.** Node 22: `pnpm typecheck` passed. The bank reconciliation, report payment gate and manual finance suites passed 12 tests. OnlinePay passed 16 tests, including its Chromium and WebKit fixture checks. The payment gate exercised 256 four-action traces. The new tests also reject an earlier debit and reuse of a reversal debit as another credit.

### #102 · Optional customer card settlements · 2026-12-18

- **Local implementation.** OnlinePay retains separate test and live merchant connections. Exact verified sale captures remain separate from bank proceeds. The existing settlement service matches the gross and fee of each authorised order to one actual net bank credit, with durable batch identity and replay protection. The Billing view now shows the merchant batch, bank statement and gross, fee and net for each allocation. Historical allocations without a saved batch ID show the internal batch reference.
- **Evidence.** The disposable OnlinePay service test creates two accepted report orders, checks that capture alone cannot release work, rejects missing fees and incorrect or duplicate allocations, records one combined credit, replays it, and holds the affected order after a chargeback. The breakdown was checked at 320 px in Chromium and WebKit in both themes. The finance and report payment gate suites cover adjustment, stale evidence and reversal checks.
- **Limits.** All merchant and bank responses were fixtures. No live card transaction, bank statement, transfer or customer communication was made. Real settlement still requires independently verified merchant and bank evidence and the existing owner approvals. A production bank adapter remains unconfigured.
- **Checks.** Node 22 typecheck and workspace build passed after installing the checkout showcase dependencies with npm ci. The OnlinePay, manual finance and report payment gate suites passed 21 tests. The Cloud matrix completed 520 layouts per engine. Chromium reported no errors. WebKit exited with stylesheet CSP console warnings across routes, as recorded in the earlier #158 verification. The normal dashboard policy remains unchanged.


### #103 · Release paid work once · 2026-12-18

- **Local implementation.** `src/orders.ts` verifies the saved catalog inputs, fingerprint and report before release and rejects a Job identity that differs from the invoice. `src/order-operations.ts` repeats the catalog check at execution alongside current payment and agreement checks. The existing finance transaction and idempotent Job store retain the invoice identity on recovery.
- **Verification.** Node 22: `pnpm typecheck` passed. The bank reconciliation, report payment gate, orders, order reads, manual finance and OnlinePay suites passed 43 tests. Fixtures cover duplicate service settlement, stale inputs, reversal, mismatched Job identity and lost enqueue response. The payment gate also covers 256 four-action traces. The order-read fixture now supplies a valid Chief creation time.
- **Limits.** These are disposable local fixtures. No live settlement, inference, delivery or bank access was performed. Multiprocess crash timing and an actual bank or merchant integration still require separate verification.
- **Next unit.** Follow the next unblocked issue in the implementation dependency graph.

### #107 · Simulated Owner payout submission · 2026-12-18

The operating expense service calculates distributable Owner cash after
reconciled earnings, existing payout holds, operating commitments and reserves.
A local-only simulation prepares a uniquely identified payout with explicit
confirmation, checks the saved destination and current mandate, and rechecks
bank limits and cash before recording a pending submission. Replays retain
the same identity. Simulated submissions are separately labelled in the
service position and never count as verified receipts.

The Node 22 payout submission, calendar, eligible surplus and operating expense
suites passed, and typecheck passed. The disposable tests cover missing
confirmation and mandate, changed or stale destination, insufficient cash,
per-transfer and daily limits, and duplicate identities. No live bank adapter,
transfer or account access was used. Production transfer authorization and
independent receipt evidence remain separate prerequisites.

### #105 · Verified paid report delivery · 2026-12-18

- **Local implementation.** `src/orders.ts` rechecks the current successful, non-owner-resolved Job output against the verified catalog revision when preparing, releasing or recording a report. The sales send check reads the current Job evidence through `src/order-operations.ts` immediately before dispatch. `src/customer-records.ts` exposes the separately recorded delivery receipt and revision alongside quote acceptance, preserving the receipt after a reversal.
- **Verification.** Node 22 targeted orders and customer-records tests cover changed output, owner resolution, permission withdrawal, settlement reversal, receipt history and idempotent recovery after a lost connector response. The report payment gate, bank reconciliation, OnlinePay, manual finance and order reads suites also passed. Run `pnpm typecheck` and `pnpm exec vitest run --maxWorkers=1 --minWorkers=1 src/__tests__/{orders,customer-records,report-order-pay-gate,bank-reconciliation,onlinepay,manual-finance,order-reads}.test.ts` for the local checks.
- **Limits.** Delivery acceptance still requires a separate explicit buyer confirmation through the existing growth action. Connector recovery depends on the connector's durable idempotency contract. No live mail, payment, bank access or customer data was used. Continue with the next unblocked issue.

### #104 · Refunds and disputes, local service verification

The local finance service records policy-authorised claims against the original
bank or merchant route. It serialises competing claims, protects reconciled
funds and reserves, and holds disputed or uncertain effects. Verified return
evidence records bank refunds or existing card adjustments once. Confirmed
returns invalidate exact payment authority and appear in finance history.
Dispute and uncertain-claim release require verified resolution evidence.

Disposable fixtures cover partial returns, duplicate callbacks, redirection,
competing processes, dispute holds, no-effect recovery and card adjustments.
Run `pnpm exec vitest run src/__tests__/refund-resolution.test.ts src/__tests__/manual-finance.test.ts src/__tests__/report-order-pay-gate.test.ts src/__tests__/onlinepay.test.ts`
and `pnpm typecheck` under Node 22. No live provider adapter, refund dispatch,
bank transfer or customer communication was exercised. A production adapter
must independently verify policy, provider authority and authenticated return
or resolution evidence before these service operations can be used.

### #108 · Independent Owner receipt reconciliation · 2026-12-18

The local service links statement debits to matching simulated submissions,
rejects reused or ambiguous transfer identities, and reconciles independently
matched destination credits, partial returns, recoveries and fees once.
A debit alone remains pending. Returns restore the shortfall and block growth;
verified fees reduce cash and earnings. The service exposes a traceable history
with hashed statement and transfer identities.

Node 22: the payout submission and calendar, eligible surplus, operating
expenses, finance position, manual finance and strict revenue suites passed
(83 tests before the final identity regression). The final payout submission
suite passed 8 tests, and typecheck and git diff --check passed. Run
`pnpm exec vitest run src/__tests__/{owner-payout-submission,owner-payout-calendar,eligible-surplus,operating-expenses,finance-position,manual-finance,strict-revenue}.test.ts --maxWorkers=1 --minWorkers=1`.

These checks use disposable fixtures. An authenticated independent statement
adapter and live bank authority remain unverified. No live transfer or account
access occurred.

### #109 · Local commercial order rehearsal

The disposable customer-record service rehearsal creates one dated quote and
invoice, checks invalid CSV and short payment holds, replays the invoice and
settlement, verifies the single pinned report Job, sends the checked report
through a fixture mailbox and records separate buyer acceptance. It checks
unknown contribution before cost attribution, then reconciles delivery,
acquisition and labour costs. A separate process reads the persisted result.
A bank reversal removes acceptance and blocks further delivery while retaining
the incurred costs.

Under Node 22, the customer-record suite, payment-gate invariant, OnlinePay,
manual-finance, bank-reconciliation, orders and order-reads suites passed.
The existing `node scripts/verify-commercial-pilot.mjs` and `pnpm typecheck`
also passed. The signed trading identity and all buyer, bank and mailbox
evidence are local fixtures. Live settlement, delivery, independent demand
and real profitability remain unverified. The report Job uses the deterministic
catalog artifact and has no provider attempts. No live operation was performed.
Next, persist commercial objectives under #110.

### #116 · Repeat business and permitted follow-up · 2026-12-18

Sales now shows first and repeat buyers, due permitted follow-ups, renewed,
lapsed, cancelled and refunded or reversed organisations. Accepted current
and future monitoring periods are shown separately from active confirmed
receipts. Buyer-reported satisfaction and savings are recorded with outcome
evidence and never counted as cash. Cancellation holds further report work
and renewal; any return of funds follows the separate refund process.

A repeat quote requires a fresh buyer request and exact acceptance, fresh
approved exports, a distinct period and its own settlement. Linked contacts
share period and file-duplication checks. Follow-up permission expires and
withdrawal suppresses reminders. The existing reviewed email flow retains
its approval and permission checks. No automatic debit or live message is
authorised by these changes.

Node 22 disposable service fixtures cover cancellation, refund/reversal,
opt-out, satisfaction and reported savings, linked contacts, missing and
reused files, duplicate periods, early quotes and a lapsed buyer returning.
The report payment invariant, customer records, orders, bank reconciliation,
order reads, OnlinePay and manual finance suites passed. Sales dashboard
browser checks passed in Chromium and WebKit in both themes, including a
320 px layout check. Workspace build and typecheck passed. No live payment,
provider or customer communication was exercised. Live demand, buyer
satisfaction and recurring receipts remain unverified.

### #124 · Retention cases before Retirement · 2026-12-18

The managing Chief records the strongest case to retain or reassign a Worker.
The service requires comparable verified role-specific findings before and
after a recorded improvement or reassignment period. Insufficient evidence,
including Business closure alone, retains the Worker. A supported case is
deferred until a Principal exists. The Principal records the ruling, and only
the managing Chief can execute an adverse ruling. New assignments stop while
that ruling stands. Jobs, customer reports, financial allocations and
unconfirmed provider or mail effects must be resolved before active access
is removed. The identity, records and decision events remain available as
history.

Node 22 disposable service checks cover weak evidence, no Principal, exclusive
authority, an adverse ruling, blocked open work, successful retirement and
subsequent access denial. The worker retirement, performance, quality and
Team ownership suites passed, along with TypeScript checking. No live
operation was performed. Obligation transfer is not automated here, so
outstanding obligations must be settled through their existing workflows.

### #128 · Staged workforce census · 2026-12-18

The Agents Team view reports the launch-to-day-26 targets from the original
Chief's creation timestamp. It counts each identity once, including Chiefs.
Current targets exclude retired identities, whose recorded history remains
visible in the stored total. Active, idle, queued, suspended and unavailable
states are reported separately. An adverse Retention ruling stops new work
and is included in the suspension explanation. Missing provider, pause and
unconfirmed execution evidence remain visible alongside the numeric gap.
The census does not authorize recruitment or dispatch. Live capacity remains
unverified and the existing funding, ownership and dispatch gates still apply.

Disposable Node 22 checks exercise each milestone through 5,000 lightweight
identities, a 5,000-profile roster, restart and missing-state recovery, and
retirement and adverse rulings through the roster service. Run
`pnpm exec vitest run src/__tests__/workforce-growth.test.ts src/__tests__/worker-retirement.test.ts src/__tests__/team-ownership.test.ts`,
`pnpm typecheck` and `pnpm build:workspace`. These checks do not establish
safe live concurrency, host capacity, funding or a justification to recruit.
No live dispatch, provider calls or provisioning were performed.

### #139 · Integrated commercial rehearsal · 2026-12-18

The disposable service rehearsal in `customer-records.test.ts` uses the
local public enquiry listener, a saved operating mandate and bank details,
and the normal sales, order, finance and expense services. Four fixture
buyers are needed to cross the initial AUD 1,000 protected Owner threshold.
Each enquiry and invoice is replayed. Short payment and delivery before
settlement are rejected. The first report exercises a failed fixture mailbox
request and a subsequent approved send. The other reports use the manual
delivery receipt route. Acceptance is recorded separately for each order.

Redacted reconciliation, in AUD

| Evidence | Amount |
| --- | ---: |
| Four exact bank receipts, 4 × 299 | 1,196.00 |
| First order delivery cost | 2.00 |
| First order labour cost | 1.00 |
| Accepted contribution, first order | 296.00 |
| Accepted contribution, other three orders | 897.00 |
| Total contribution | 1,193.00 |
| Protected Owner amount, including half of 193.00 surplus | 1,096.50 |
| Growth, 30% of surplus | 57.90 |
| Additional reserve, 20% of surplus | 38.60 |
| Verified Owner credit after matching debit | 1,096.50 |
| Reinvestment expense, replayed once | 10.00 |
| Remaining growth | 47.90 |
| Cash after payout and expense, including 10.00 opening funds | 97.50 |

Before cost reconciliation, contribution remains unknown and growth is
blocked. Before the Owner credit, growth is blocked. A returned Owner
transfer blocks growth again. Reversing the first bank receipt removes its
acceptance, retains its 3.00 incurred costs and blocks further delivery.

Run under Node 22 with `pnpm exec vitest run src/__tests__/customer-records.test.ts
-t 'rehearses public enquiries'` (on one line). The payment-gate, bank,
manual-finance, OnlinePay, order and payout suites provide separate bounded
checks. All identities, mailbox responses, statements and costs are local
fixtures. The public listener is loopback only. No live provider, payment,
customer or transfer was used. Card and escrow routes are outside this
bank-only rehearsal. Live demand, bank settlement, provider delivery and
profitability remain unverified.

### #140 · Integrated fleet scale and recovery rehearsal · 2026-12-18

The disposable service test in `src/__tests__/fleet-scale-recovery.test.ts`
creates 1 then 25 complete identities. It promotes the original Chief,
transfers a Worker and checks exclusive management. It exercises the normal
queue and Worker entry points with distinct fixture provider accounts,
including duplicate attempts. A simulated low-memory host runs one job at
a time, a simulated healthy host reaches four simultaneous fixture requests,
and a hard memory limit stops dispatch. No provider request leaves the test.

The same fleet migrates one older agent database through the startup upgrade,
queues work across an outage, requires Continue, and preserves the independent
fleet pause. After resuming the original fleet, the pending job runs once.
Backup and restore preserve the roster. A fresh process can inspect the
restored copy, and clearing its Owner pause still cannot grant execution.

One Node 22 run measured the following on the local machine while other
verification was running. Times include test overhead and are not sustained
capacity measurements.

| Operation | Observation |
| --- | --- |
| First identity setup | 75 ms |
| Add 24 complete identities | 1,257 ms |
| Fleet file size at 25 identities | 20,386,688 bytes |
| Single database upgrade | 4 ms |
| Promotion | 105 ms |
| Owner roster read | 90 ms |
| Queue scan | 58 ms |
| Job preview read | 3 ms |
| Enqueue to first fixture request | 135 ms, including inspection and scan |
| Backup / restore | 2,097 / 1,603 ms |
| Fresh-process startup and roster read | 1,090 ms, including TypeScript loader |
| Test process RSS | 154–223 MiB across the rehearsal |

The separate in-memory census exercises idle and synthetic fresh-running
records at each scheduled milestone through 5,000. At 5,000 the single
calculation took 3.13 ms idle and 10.8 ms synthetic-running in this run.
These records do not establish 5,000 working databases or concurrent jobs.
The existing profile-only roster test provides another bounded observation.
Full database startup, queue and inspection latency above 25 complete
identities, sustained live provider throughput, host sleep and actual
remote migration remain unproven. Do not infer a hardware purchase from
these results. Resource pressure, funding, provider limits and recovery
evidence must be measured on the intended host before expanding.

Run `pnpm exec vitest run src/__tests__/fleet-scale-recovery.test.ts --maxWorkers=1 --minWorkers=1`
and `pnpm typecheck` under Node 22. The test logs measurements for each run.
All funds, provider responses, identities and outage events are fixtures.
No live inference, spending, customer contact or host activation occurred.


### 23C · 2026-12-18

- **Local assessment.** `src/commerce/commercial-assessment.ts` separates supervised selling, unattended operation and expansion. The workspace readiness service returns read-only findings. The assessment requires independent accepted sales, seven uninterrupted days, thirty days of reconciled positive Profit, three-buyer contribution and ten-buyer repeat-demand review.
- **Verification.** `src/__tests__/commercial-assessment.test.ts` exercises successful and blocked service decisions using a disposable trusted evidence adapter. Fixtures, reversals, missing costs and Owner intervention cannot establish live success. Run `pnpm exec vitest run src/__tests__/commercial-assessment.test.ts` and `pnpm typecheck` under Node 22.
- **Limits.** Existing finance records supply a count of recorded accepted orders but lack independently validated provenance and continuous day-level Profit and intervention evidence. The default adapter cannot certify live success. No production activation, contact, payment or deployment was performed. Collect independent evidence and connect a verified read-only adapter before reviewing live operating modes.
