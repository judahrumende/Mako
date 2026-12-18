# Archipelago commercial build prompts

Start with **00**. Paste one fenced block at a time in the project root. Each starts with the installed `/grill-with-docs` command. Answer its decision rounds before implementation. If your client does not expose the command, explicitly invoke `grilling` and `domain-modeling` together, as the installed skill specifies, then paste the brief. Use a fresh session for each new unit and keep fixes in the same session.

The numbers match the original roadmap. **Follow the order below**, which puts the first complete order before expansion. A dependency means its relevant checks passed, not just that somebody ran the prompt. After 00, `plans/commercial-progress.md` carries the shared instructions, evidence and unresolved decisions between sessions.

|Milestone|Run in this order|Exit condition|
|---|---|---|
|Baseline and safety|00 → 01 → 20 → 21 → 11|The owner can see blockers, protect customer data and bound costs.|
|First order|03 → 05 → 08 → 09A → 12 → 10 → 23A|A disposable customer order goes from agreement to settled payment, verified delivery and cost reconciliation.|
|Find a buyer|04 → 06 → 02A → 18 → 17A → 23B|One independently verified customer has paid and accepted delivery, or the pilot reports why it did not happen.|
|Dependable operation|19 → 14 → 16 → 02B → 17B|The Chief can continue useful work, recover and explain decisions.|
|Expand after demand|09B → 07 → 15 → 13 → 22 → 23C|Expand only where demand, margins and capacity justify it. Optional units can be deferred with a reason.|

## 00 · Establish the baseline and shared execution rules

```text
/grill-with-docs Help me turn Archipelago into a reliable owner-operated business. Start by inspecting this repository. Ask me only decisions you cannot resolve from evidence, in dependency order, with recommendations. Record settled vocabulary and significant decisions as we go. After the interview complete this planning unit; do not implement application features yet.

Read AGENTS.md, docs/agents/domain.md, GLOSSARY.md, relevant docs/adr records, AUTOPILOT-OWNER-EXPERIENCE.md, CUSTOMER-GROWTH-PLAN.md, DEMAND-VALIDATION-PLAN.md, REVENUE-GROWTH-STRATEGY.md, MCP-SALES-PLAN.md and plans/archipelago-build-prompts.md. Inspect current source, tests and working-tree changes. Treat proposals as hypotheses. Check which features already work, which are partial, which are missing, and which require live evidence. Trace a supplier audit from lead to delivery, including the first place it can fail. The AUD 299 offer is a hypothesis, not proof of demand.

Create plans/commercial-progress.md with a section called Execution rules and a row for every unit in this pack. Record dependencies, owner decisions, responsible source files, relevant test commands, blockers, status, evidence, and next runnable unit. Map existing architecture and business documents rather than duplicating them. Add a short pointer in AGENTS.md if useful. Keep the existing single glossary and docs/adr convention.

Write these binding Execution rules for every subsequent unit:
1. Run grill-with-docs first. Read repository instructions, glossary, relevant decisions, the tracker and the actual implementation. Resolve factual questions through inspection; ask for consequential owner decisions and wait. Preserve accepted decisions. Flag conflicts. Document agreed terms and durable decisions. Then implement the scoped unit, not just a plan. Reuse existing modules and prove existing behavior before adding code. Respect local uncommitted changes.
2. Verify prerequisites. Mark the unit in progress. Work only in this repository and disposable local fixtures. Never use live credentials or customer data, send real communications, create live accounts or invoices, spend, move money, deploy, publish, push or change financial permissions. Any such action needs separate explicit authorization for that exact action. An interview answer is not live authorization. Never record invented demand, consent, receipts, delivery, profit or test success as real.
3. Keep private and public surfaces separate. Preserve business isolation, owner consent, spending caps, protected reserves, payment settlement, reversal checks, duplicate-safe recovery and backup exclusions. Use existing migrations and test restart and replay where relevant. No fake production data, silent fallback to paid work or retries of uncertain external effects.
4. Use Node 22, pnpm and the repository's existing checks. Run targeted behavior tests and pnpm typecheck for application changes. For UI follow AGENTS.md, DESIGN.md and ANIMATION.md, inspect the live Cloud reference, reuse real components, rebuild affected assets and run the required Chromium/WebKit checks in both themes. Cover narrow layout, keyboard, reduced motion, empty, loaded, stale and error states. For settlement or report queue changes read the report-order-pay-gate skill and run its invariant checks.
5. Before claiming completion exercise the normal entry point and at least one failure case. Record changed paths, commands, results, unresolved risks and next unit in the tracker. Separate local verification, owner checks and live proof. If blocked, finish independent local work and name the exact blocker. Keep the tracker free of secrets and private customer information.

Run a baseline typecheck and the smallest existing disposable tests covering sales, order gating and delivery. Report failures without attributing them to future work. End with the first runnable unit and the riskiest unverified assumption.
```

## 01 · Business readiness

```text
/grill-with-docs Build an owner-facing answer to “Can I take and fulfil a paid order today?” Requires 00. Follow plans/commercial-progress.md Execution rules through implementation, verification and handoff.

Trace /api/workspace-readiness, src/dashboard/public/workspace-home.js, provider-capabilities.ts, Sales, Finance and dispatcher status. Extend the existing readiness model. Separate ability to research, contact, invoice, settle, deliver and run unattended. Show each check's evidence, last check time, blocking reason and direct remediation link. Cover Chief setup, text and bounded work providers, provider billing, allowance, reserve, inbox, search, business identity, receiving bank, optional merchant route, worker heartbeat and outstanding financial exceptions. Show demo, fixture, live, unknown and stale states honestly. A file's presence is not proof of a working connection. Never probe a paid endpoint on page load. Make optional cards nonblocking for valid bank-only operation.

Verify fresh fleet, configured but paused, expired credentials, exhausted budget, missing bank, stale service, test-only payment and ready bank-only fixtures. From Home follow a fix link and see the applicable status update without exposing secrets. Report what still needs owner verification.
```

## 20 · Customer data and operational security

```text
/grill-with-docs Protect customer documents and isolate each Business before taking orders. Requires 01. Follow plans/commercial-progress.md Execution rules.

Map where customer files, messages, credentials, generated reports, logs and backups travel. Inspect existing file provenance, delegated access, mail authority and backup exclusions. Document a retention and access matrix. Implement the highest-risk missing controls first: authorize by Business, customer and order on each read/write/download; validate file type, size, structure and safe names; keep uploaded content as data, never a source of agent instructions; redact sensitive logs and prevent secrets entering browser storage, reports or backups. Review local storage permissions, encryption and key recovery. Do not migrate real data or rotate keys. Add a dry-run retention/deletion workflow that preserves required financial evidence and a short incident response guide.

Prove one customer cannot retrieve another's fixture file, a changed source invalidates stale delivery, an unsupported upload fails before processing, a document cannot authorize email or spending, and restore does not expose credentials. Record any protections that depend on the host or owner.
```

## 21 · Australian business identity, terms and compliance

```text
/grill-with-docs Build an Australian trading-readiness workflow. Requires 01 and 20. Follow plans/commercial-progress.md Execution rules.

Inspect business identity, invoice, sales tax evidence, permission and opt-out records. Ask only unresolved business decisions. Support owner-confirmed legal/trading identity, ABN where applicable, GST status, invoice contact, service scope, customer data handling, third-party processing, corrections, refunds and cancellation. Distinguish required, optional, unknown and professional-review items. Record policy versions, acceptance and evidence references. Prepare editable draft terms, privacy, refund, complaint and incident procedures. Include registration, record keeping, insurance, consumer, privacy and commercial messaging review. Use current official Australian sources if access is authorized; otherwise label specifics unverified. Do not invent legal requirements, tax rates, registrations or legal approval.

Verify invoices for confirmed GST and non-GST fixture businesses, missing or contradictory identity, changed terms after acceptance and withdrawn contact permission. Show the owner exactly what they must verify with an adviser before trading. Never publish drafts.
```

## 11 · Spending limits and emergency controls

```text
/grill-with-docs Prove Archipelago cannot silently exceed the owner's financial authority. Requires 01. Follow plans/commercial-progress.md Execution rules.

Inspect src/inference/approved-model-spending.ts, provider-usage.ts, business-sales.ts, growth-policy.ts, purchase approvals, parent/helper budgets and fleet pause. Build a single owner view of applicable per-request, job, agent, Business, calendar-period and fleet limits. Identify missing daily, weekly or monthly controls and implement agreed limits without raising existing ones. Preserve explicit zero, unknown charges, currency separation and the protected reserve. Reserve before dispatch, reconcile actual charges once and retain uncertainty when an effect is ambiguous. Detect unusual spend and recurring commitments; prevent auto-top-ups. Pause new work promptly without implying that in-flight effects were undone.

Race two fixture jobs against the last available allowance. Verify only eligible work starts. Test cutoff boundaries, restart, duplicate callback, unknown conversion, missing rate, exhausted API cap, helper calls, paused fleet and reversal of reinvestment eligibility. Show the owner the precise reason a request was declined.
```

## 03 · Sellable supplier audit and file acceptance

```text
/grill-with-docs Turn the existing supplier comparison into one precisely scoped offer a customer can evaluate. Requires 20, 21 and 11. Follow plans/commercial-progress.md Execution rules.

Inspect src/skills/supplier-export.ts, src/skills/catalog-report.ts, src/sales-demand.ts, src/sales-orders.ts and the practice workflow. Verify current currency and version support rather than relying on old planning notes. Define a versioned offer with price, billing currency, source currency, supplier, comparable unit, expected files, allowed precision, row limits, turnaround, deliverables, exclusions, correction policy and expiry. Treat AUD 299 as the initial price hypothesis. Keep alternatives as experiments, not active commitments.

Implement a pre-invoice compatibility check and actionable rejection reasons. Handle malformed rows, duplicate or missing SKUs, leading zeros, invalid prices, mixed units, currency ambiguity, additions, removals and unchanged items. Show financial impact only with validated quantities. Produce a clearly synthetic sample report and customer-facing offer summary using the actual engine.

Verify against independently calculated expected rows and totals, identical data, mixed currencies, invalid inputs and changed files. Confirm the sample cannot create an order or revenue. Record exactly what formats are supported.
```

## 05 · Customer records, quotes and sales pipeline

```text
/grill-with-docs Make Sales show who the customer is, what was agreed and the next legitimate action. Requires 03. Follow plans/commercial-progress.md Execution rules.

Start with src/sales.ts, sales-store.ts, sales-demand.ts, sales-orders.ts and src/dashboard/sales-service.ts. Reuse the current Sales source of truth. Separate organisation, contact, opportunity, permission, quote, acceptance, order and outcome. Preserve history and handle multiple contacts at one organisation without inflating customer counts. Build a chronological customer view with requirements, messages, objections, quote revisions, price, expiry, next action, owner, due date, loss reason and repeat business.

Derive states from evidence: discovered, qualified, permitted, contacted, interested, quoted, accepted, awaiting payment, settled, in production, delivered, accepted by customer and repeat purchase. Support decline, expiry, cancellation and disputes. Never infer consent from discovery, acceptance from a reply alone or settlement from an invoice. Generate proposal drafts within approved pricing limits. Require approval for exceptions.

Verify duplicate imports, two contacts, withdrawn consent, expired quote, revised terms, lost deal, stale evidence and restart. Walk a fixture through the UI from enquiry to exact accepted terms. No live mail or money.
```

## 08 · Business inbox and approved communication

```text
/grill-with-docs Make incoming customer messages and outgoing approvals dependable. Requires 05. Follow plans/commercial-progress.md Execution rules.

Inspect src/integrations/business-mcp.ts, business-sales.ts, sales-mail.ts, ordinary-mail-authority.ts and existing Gmail support. Keep the original mailbox for existing conversations. Provide setup and diagnostic guidance for a dedicated inbox, sending identity, SPF, DKIM and DMARC where relevant. Distinguish owner-confirmed DNS from verified provider evidence. Do not change DNS or provision anything.

Wire bounded inbound polling, message-ID deduplication, thread ownership, safe attachment intake, reply classification, bounce handling, opt-outs, response deadlines and unanswered enquiries. Prepare personalised draft replies, signatures and follow-ups for owner review. Bind approval to exact recipient, thread, content and attachments. Recheck authority at dispatch. On uncertain send reconcile the recorded effect before any retry.

Use local provider fixtures for reply, forwarded message, bounce, opt-out, duplicate delivery, edited approved draft, timeout after send and restart. Confirm exactly one visible thread and no duplicate send. Provide an owner-only live connection checklist.
```

## 09A · Direct bank invoices and settlement

```text
/grill-with-docs Complete the shortest trustworthy payment route for a supplier order using direct bank transfer. Requires 03, 05, 08 and 11. Follow plans/commercial-progress.md Execution rules and the report-order-pay-gate skill.

Trace the accepted quote, approved file pair, invoice draft, payment reference, bank receipt, order release and reversal paths. Reuse existing order and bank ledgers. Link the exact offer and file fingerprints to a unique invoice reference. Separate sent, due, partial, excess, unmatched, settled, disputed, refunded and reversed amounts. Make exceptions visible for owner resolution. Do not treat manual banking as a live feed. Only verified matching settlement can release one eligible report job. Recheck payment at delivery. Keep the fictional Owner checkout completely separate.

Exercise a local accepted quote through invoice, partial payment, exact settlement, duplicate receipt, restart, conflicting evidence, refund and reversal before/after queueing. Assert no premature or duplicate job and no delivery after invalidation. Run the existing payment invariant suite. Document the first live bank check for the owner without issuing a real invoice or touching funds.
```

## 12 · Quality control, delivery and corrections

```text
/grill-with-docs Build a verified delivery path for paid supplier reports. Requires 09A and 08. Follow plans/commercial-progress.md Execution rules and report-order-pay-gate.

Trace the existing report job, saved file provenance, draftSalesDelivery, draftSalesCorrection and customer review records. Validate the accepted source pair again. Generate a readable branded summary and machine-readable spreadsheet-compatible output. Add a printable PDF path using existing tooling where practical. Show changes, additions, removals, assumptions and reconciliation totals. Check the output independently against source rows with exact monetary arithmetic. Keep recommendations separate from measured facts. Block incomplete, stale or inconsistent work.

Track delivery deadlines and bind the owner-approved draft to exact artifacts, order, recipient and active payment. Capture delivery evidence separately from buyer acceptance. Retain prior versions, permit documented corrections and route refund decisions to the owner.

Test a known fixture with independently expected results, a deliberately wrong total, missing file, altered report, reversed receipt, duplicate send, failed delivery, correction and final acceptance. Inspect the exported report, not only its database status.
```

## 10 · Financial truth and profitability

```text
/grill-with-docs Give the owner a defensible answer to “What did this order earn after costs?” Requires 11, 09A and 12. Follow plans/commercial-progress.md Execution rules.

Trace src/growth-accounting.ts, growth-cost-sources.ts, commercial-pilot.ts, card-settlement.ts, workspace-finance.js and workspace-home.js. Reconcile existing records instead of introducing a competing ledger. Explain the scope of any distinct USD pilot versus AUD operating figures. Preserve invoice, receipt, refund, reversal, processor fee, AI, search, email, subscription, advertising, delivery and owner-time evidence. Separate capital, cash flow, reserves, commitments, tax provisions, reinvestment and owner withdrawals from revenue and expenses. Require documented currency conversion and allocate shared costs once.

Expose reconciled order contribution, gross and net results when supported, cost by service and agent, cash available, runway, acquisition cost, repeat revenue and return on invested capital. Define denominators and periods. Show unknowns and missing evidence instead of zero or false precision. Replace Home's unavailable profit only when completeness is established. Add a traceable export.

Test a hand-calculated profitable order, loss, duplicate cost, unknown API charge, unconverted USD, partial refund, reversal, zero buyers and shared cost. Reconcile Home, Finance and export to identical evidence.
```

## 23A · First complete local order

```text
/grill-with-docs Prove the first commercial milestone end to end. Requires 01, 20, 21, 11, 03, 05, 08, 09A, 12 and 10. Follow plans/commercial-progress.md Execution rules.

Create a repeatable disposable verification script using scripts/verification-fixture.mjs and existing provider fixtures. Drive the real dashboard and services, replacing only external systems at their boundaries. Start with a fresh fleet and verify the blocked state. Configure a fixture Chief, budgets and inbox. Record a permitted enquiry, approved quote, exact buyer acceptance, compatible exports, bank invoice, matching receipt, one job, verified artifacts, approved delivery, buyer acceptance and reconciled contribution. Preserve identifiers and timestamps in a redacted evidence bundle.

Repeat with bad files, expired consent, unavailable provider, missing costs, duplicate callbacks, restart during processing, ambiguous send, changed attachment and reversed payment. Ensure no unauthorized action, duplicate order or overstated profit. Run the payment invariant, typecheck and both browser checks. Fix failures within scope and rerun. Report local pass/fail separately from live readiness. Never call this a real sale.
```

## 04 · Customer acquisition

```text
/grill-with-docs Build a small, measurable way to find the first qualified buyer. Requires 05, 08, 11 and 23A. Follow plans/commercial-progress.md Execution rules.

Review the demand-validation plan, src/sales-demand.ts, existing search adapters and Sales UI. Define an initial customer profile around distributors receiving frequent price lists. Support referrals, owner introductions, bookkeepers, inventory consultants, public buyer requests, appropriate marketplaces, inbound enquiries and approved search. Record source, date, evidence, organisation, fit rationale, urgency, potential value, estimated cost, permission status and next action. Separate a plausible lead from a buyer expressing demand.

Implement transparent ranking, duplicate handling, channel limits, partner attribution and opt-out suppression. Prepare channel-specific drafts only when permitted. Preserve existing search quotas and owner funding. No harvesting personal details, unsolicited sending or automatic account creation.

Run synthetic leads from several channels, including duplicate organisations, missing evidence, an opt-out and an expired referral. Verify explainable ranking, no unauthorized contact, no double-counted customers, and a visible next action in Sales.
```

## 06 · Public website and enquiry intake

```text
/grill-with-docs Build a local preview of a customer-facing website for the validated supplier audit offer. Requires 03, 05, 20, 21 and 04. Follow plans/commercial-progress.md Execution rules.

Inspect any existing website and hosting conventions. Establish a separate public entry point and explicit data boundary. Never expose the private dashboard, agent APIs, local filesystem, secrets or administration routes. Use the approved offer version to explain target customer, benefit, supported inputs, sample output, price, turnaround, exclusions, process, FAQs, contact, terms, privacy and refunds. Use clearly synthetic examples. Publish no invented savings or testimonials.

Implement accessible quote requests with server validation, duplicate handling, abuse limits, minimal personal data, source attribution and an explicit contact preference. Use a narrow intake adapter into Sales; no direct public access to the private database. Defer private uploads to the secure intake route. Add metadata, privacy-conscious conversion events, error recovery and mobile layouts.

Verify local desktop and mobile enquiry submission, failure and retry. Confirm a single unqualified enquiry reaches Sales, no automatic commercial consent is inferred and no admin route is served by the public entry point. Do not deploy.
```

## 02A · Chief of Staff daily operating loop

```text
/grill-with-docs Make the Chief choose and carry out the next useful permitted commercial action. Requires 01, 04, 05, 08, 10, 11 and 23A. Follow plans/commercial-progress.md Execution rules.

Inspect the existing Chief, scheduled jobs, business playbooks, growth policy, delegation and admission code. Build on that scheduler. Give each objective a measurable outcome, evidence, priority, responsible agent, deadline, maximum cost, next action and stop condition. Prioritise existing customer commitments, replies, paid work, deadlines and corrections before prospecting. Distinguish research, preparation, approval and execution. Record why a task was selected and what happened. Generate bounded follow-ups from actual events. Ask once for a genuine decision and wait without repeating requests.

Prevent loops, duplicate admissions, spending without a budget, contact without permission and idle research when there is no useful next step. Surface the next action or explicit blocker on Home. Test an incoming enquiry, overdue paid order, no opportunities, paused fleet, exhausted budget, changed decision, concurrent ticks and restart. Confirm outstanding work resumes once and no model call is needed merely to evaluate deterministic eligibility.
```

## 18 · Notifications and daily briefing

```text
/grill-with-docs Make the owner aware of urgent business events without watching the dashboard. Requires 02A and 10. Follow plans/commercial-progress.md Execution rules.

Use the existing Inbox, notification centre, workspace notices and Chief activity records. Define actionable events for replies, accepted quotes, settled or reversed funds, delivery approvals, complaints, corrections, expenses, expiring credentials, repeated failures, overdue jobs and low reserves. Group duplicates, preserve read and resolved state, add priority, quiet hours, delivery preferences and a link to the exact decision. Keep sensitive details out of notification previews.

Generate one concise daily briefing from real records with period and freshness: receipts, expenses, missing costs, outstanding invoices, new leads, replies, delivered work, pending decisions and the next priority. Support a local preview for optional remote channels. Explain why a stopped process needs an independent monitor.

Verify duplicate events, restart, stale sources, quiet hours, midnight boundaries, resolved issues and an empty day. Every amount must reconcile with Finance. No real notifications or emails.
```

## 17A · Local reliability, recovery and backups

```text
/grill-with-docs Make the local business survive interruptions without duplicating paid work. Requires 02A, 18 and 23A. Follow plans/commercial-progress.md Execution rules.

Inspect Start Archipelago.command, scripts/archipelago.sh, src/supervisor.ts, dispatch locks, job queues, provider attempts, backup and migration code. Document what happens when the tab closes, the Mac sleeps or the process exits. Implement missing health, heartbeat, stuck-work detection, bounded backoff and recovery. Separate safe retry from uncertain external effects. Respect the fleet pause across restart. Provide an opt-in startup configuration preview and recovery instructions without installing background services on this Mac.

Add a disposable backup/restore drill with integrity checks, version compatibility and explicit reconnection of excluded secrets. Test crash during dispatch, ambiguous provider response, interrupted send, lost network, expired lock, two workers racing, missing credential, corrupt backup and clean restore. Prove no duplicate billable effect, lost decision or automatic resumption of paused work. Report recovery limitations.
```

## 23B · First real customer pilot preparation

```text
/grill-with-docs Prepare an owner-run 14-day pilot to test whether an independent buyer will pay for the supplier audit. Requires 23A, 04, 06, 02A, 18 and 17A. Follow plans/commercial-progress.md Execution rules. This prompt authorizes preparation and local verification only.

Build a pilot checklist and evidence view using existing Sales and Finance records. Identify one audience, one offer, permitted channel, approval steps, customer file exchange, delivery window, current cost assumptions and exact stop conditions. Treat AUD 20 starting capital with AUD 10 protected as an illustrative scenario only. Never change configured funds. Require owner confirmation of actual allowances, rates, identity, inbox and bank route before any live action.

Run a dry rehearsal. Produce owner instructions for verifying a genuine enquiry, quote acceptance, independent payment, bank settlement, delivery evidence, buyer satisfaction, costs, review time and contribution. Keep unsuccessful tests visible with their reasons. Test no buyer, a declined quote, a disputed payment and a satisfied fixture customer. Mark local preparation separately from live success. Stop before contacting a person, spending or creating live records. Never mark the first sale complete without independent evidence.
```

## 19 · Owner dashboard and experience

```text
/grill-with-docs Make Home answer “What earned money, what needs me, and what happens next?” Requires 01, 02A, 10, 18 and the local rehearsal in 23B. Follow plans/commercial-progress.md Execution rules.

Inspect the approved owner contract, DESIGN.md, ANIMATION.md, the Cloud reference, workspace-home.js, Agents, Sales and Finance. Present readiness, objective, next action, decisions, available funds, receipts, reconciled profit or exact missing evidence, invoice ageing and pipeline summary. Keep secondary detail behind existing navigation. In Agents show current task, reason, expected and actual cost, last meaningful result, next scheduled work and verified contribution where attributable. Expose traceable financial drill-down and export.

Preserve the Cloud artwork, shared conversation glass, existing keyboard flow and actual permissions. Reproduce remaining startup shifts and Worker layout cost using scripts/record-motion.mjs. Fix measured causes, preserve scroll on long conversations and verify small screens, slow loads and reduced motion. Compare before/after recordings. Check fresh, populated, incomplete, negative-profit and offline fixtures. No invented operational records or decorative metrics.
```

## 14 · Verified business memory

```text
/grill-with-docs Help the Chief remember useful facts across jobs without converting guesses into business records. Requires 05, 12, 20 and 02A. Follow plans/commercial-progress.md Execution rules.

Inspect conversation-memory.ts, work sessions, verified-report skills, business profiles, sales outcomes and delegation evidence. Keep one authoritative record per fact. Distinguish owner instruction, customer statement, verified result, hypothesis and stale information. Store provenance, scope, timestamp, expiry and supersession. Retrieve only relevant bounded evidence from the correct Business and customer. Provide a way to inspect, correct, retire or remove eligible memory.

Use verified feedback to propose reusable templates, industry patterns, recurring requirements and lessons from failed work. Never let remembered instructions authorize spending, contact, new access or changes to financial limits. Respect retention rules.

Test conflicting preferences, a corrected price, obsolete terms, opted-out contact, another Business, deleted documents, conversation switching and restart. Show which evidence supports a recommendation and prove a false model assumption stays unverified.
```

## 16 · Business experiments

```text
/grill-with-docs Build an evidence-based experiment workflow for pricing, customer segments and acquisition channels. Requires 04, 05, 10, 14 and the 23B rehearsal. Follow plans/commercial-progress.md Execution rules.

Inspect growth-pilots.ts, commercial-pilot.ts, growth-policy.ts and sales-demand.ts. Reuse the appropriate record for each purpose. Define hypothesis, audience, offer version, channel, start and end, budget, permitted actions, success and failure criteria, evidence and next decision. Show actual counts and denominators for discovery, permission, response, quote, payment, accepted delivery, refunds and repeats. Keep simulated results separate. Do not present small samples as reliable forecasts.

Implement stop, continue, revise and inconclusive recommendations. Freeze work at the cost or time limit. Preserve a failed test when starting a new hypothesis. Verify zero replies, one buyer with two contacts, late payment, refund, unknown spend, expired test and duplicate events. Confirm a failed test cannot silently renew funding.
```

## 02B · Chief strategy and course correction

```text
/grill-with-docs Make the Chief review commercial results and change its recommendations responsibly. Requires 02A, 14 and 16. Follow plans/commercial-progress.md Execution rules.

Extend the existing daily loop with weekly and monthly review. Compare objectives with settled receipts, accepted deliveries, verified costs, owner time, repeat demand and lost-sale reasons. Identify whether the current bottleneck is demand, permission, fit, pricing, quality, delivery capacity or missing evidence. Recommend one next action with supporting records, estimated cost range, uncertainty, deadline and stop rule. Explain why alternatives rank lower.

Permit bounded preparation within existing authority. Require owner approval for new offers, pricing exceptions, increased spend, recruitment or strategy changes outside the approved plan. Test profitable demand, no response, unprofitable work, a reversed payment, contradictory data, no available capital and repeated review ticks. Verify no duplicate decision, invented forecast or action based only on task volume.
```

## 17B · Always-on operation and independent monitoring

```text
/grill-with-docs Prepare an optional always-on operating model once local recovery works. Requires 17A, 18 and 20. Follow plans/commercial-progress.md Execution rules.

Compare an always-awake Mac, a dedicated local host and an isolated hosted service. Document recurring costs, data location, backup responsibility, credential provisioning, remote access, update rollback and availability tradeoffs. Ask before selecting a deployment target. Build only local configuration examples and a disposable rehearsal for the chosen approach. Keep the dashboard private. Ensure a single scheduler owns each fleet and prevent a restored copy from dispatching alongside the original.

Design an independent heartbeat monitor that detects a stopped service, delayed queues, backup failures and repeated restarts without disclosing customer data. Test stopping and restarting the disposable server, lost connectivity, duplicate startup, recovery from backup and rollback. Produce an owner runbook. Do not provision hosting, open public ports, install startup services or deploy.
```

## 09B · Optional card payments and settlement

```text
/grill-with-docs Verify and complete optional Westpac OnlinePay customer payment support. Requires 09A, 10, 12 and a decision that card payments are commercially useful. Follow plans/commercial-progress.md Execution rules and report-order-pay-gate.

Inspect src/dashboard/onlinepay.ts, src/card-settlement.ts, payment-evidence.ts and sales-orders.ts. Determine what already links a hosted invoice to an accepted order. Keep merchant test and live records separate. Match order, invoice, amount, currency, capture, fees, payout allocation and actual bank evidence. Preserve explicit approval and all live flags. Card capture alone is never bank settlement. Prevent duplicate bank and card proceeds. Keep the fictional £24 Owner demo unrelated.

Use local fixtures for pending, declined, partial, duplicate and mismatched captures, combined payout, missing fees, refund, chargeback, reversal and restart. Prove one eligible settlement releases at most one job and later invalidation blocks delivery. Reconcile Finance to net bank evidence. Provide a separate owner checklist for merchant approval. Never create a live link or charge a card.
```

## 07 · Customer portal

```text
/grill-with-docs Build a secure customer self-service pilot when repeated manual intake justifies it. Requires 06, 20, 05, 09A and 12. Card support is optional. Follow plans/commercial-progress.md Execution rules.

Start with an isolated local customer view for one order. Reuse established identity and authorization conventions. Ask about any consequential identity-provider decision before adding a dependency. Support secure access, expiry and revocation, approved document upload, input validation, quote review, recorded acceptance, invoice instructions, order progress, verified downloads, correction requests, support and prior orders. Add a repeat-order request and a privacy request path. Keep internal notes, prompts, other customers, financial administration and private APIs inaccessible.

Verify two fixture customers cannot access each other's orders, files or downloads. Test expired access, altered quote, duplicated upload, invalid input, interrupted upload, reversed settlement, correction history and mobile accessibility. Confirm no download before delivery authorization and no real messages, payment or deployment.
```

## 15 · Retention and repeat business

```text
/grill-with-docs Make it easy for satisfied buyers to request another audit. Requires 05, 08, 10 and 12. A portal is optional. Follow plans/commercial-progress.md Execution rules.

Inspect existing sales outcomes, repeat terms and recurring report schedules. Track delivery, documented acceptance, satisfaction, requested corrections, reported savings and permission for follow-up. Create due reminders and owner-reviewed drafts for renewal, referrals or a relevant additional service. Model scope, cadence, price, period, cancellation and fresh file requirements for ongoing work. Every new paid order must follow its own applicable acceptance and settlement rules. Do not implement automatic debits without separately approved authority.

Show first versus repeat buyers, customers due, renewed, lapsed, cancelled and refunded. Keep contracted recurring revenue separate from cash collected. Test an early renewal, same-period duplicate, missing exports, lapsed buyer returning, opt-out, cancellation, refund and two contacts at one business. No unapproved follow-up.
```

## 13 · Worker management and quality

```text
/grill-with-docs Make delegation worthwhile when the Chief has a verified capacity problem. Requires 02B, 10, 12 and 17A. Follow plans/commercial-progress.md Execution rules.

Inspect delegation-service.ts, delegation-records.ts, worker-approval.ts, background-subagents.ts, dispatch-lock.ts and the Agents inspector. Measure backlog, deadlines, review effort, failure rate and incremental cost before proposing a permanent Worker. Distinguish temporary helpers from permanent Workers. Define role templates for research, sales drafts, analysis, QA, support, finance, marketing and partnerships without creating a fleet. Preserve Chief-only access where required.

Show each assignment's outcome, evidence, scope, budget, revision lineage and reviewer. Support safe reassignment, retirement proposals and recovery. Prevent duplicate assignments, peer-data access, unapproved Worker creation, inherited excess authority and double-counted revenue.

Test no backlog, a profitable backlog, failed quality check, stale assignment, two schedulers, ambiguous creation, rejected proposal and exhausted parent budget. Use disposable fixtures only. Demonstrate why adding a Worker is or is not justified.
```

## 22 · Additional business opportunities

```text
/grill-with-docs Extend Archipelago's opportunity evaluation without launching speculative businesses. Requires 16, 02B and verified evidence about the first offer. Follow plans/commercial-progress.md Execution rules.

Inspect business-playbook-catalog.ts, business-playbook.ts, growth-policy.ts and REVENUE-GROWTH-STRATEGY.md. Map existing methods before adding candidates. Evaluate supplier monitoring, spreadsheet cleaning, inventory reconciliation, research, competitor monitoring, procurement analysis, catalogue maintenance, document processing, website maintenance, reporting, data conversion, automation and industry software. Merge duplicates.

For each credible option record target buyer, demand evidence, deliverable, required access, capability gaps, delivery risk, acquisition channel, startup and recurring costs, likely owner time, uncertainty and cheapest falsifiable experiment. Rank with transparent rules. Unknown demand is not revenue. Recommend at most one bounded next experiment and require separate approval to launch it.

Test weak evidence, incompatible capabilities, insufficient funds, a strong existing service, withdrawn buyer evidence and a negative-margin alternative. Do not build every candidate or open accounts.
```

## 23C · Final operational and commercial verification

```text
/grill-with-docs Assess whether Archipelago is ready for supervised selling, unattended operation or expansion. Requires 23A, 23B, 17A, 19, 02B and verification of any optional modules enabled. Follow plans/commercial-progress.md Execution rules.

Review the tracker, current source, outstanding defects and actual evidence. Run affected tests, typecheck, workspace build, both Cloud matrices, dashboard audits, payment invariants, isolation tests, restart, backup restoration and the complete local order rehearsal. Exercise fresh and populated states, long data, expired credentials, offline providers, budget exhaustion, duplicate effects, settlement reversals and mobile use. Repair reproducible in-scope failures and rerun.

Create a readiness report separating implemented, locally verified, owner-confirmed, live-proven, blocked and deferred capabilities. Require independently documented proof for real receipts, successful delivery, buyer acceptance, costs, repeat business, seven days of reliable operation and thirty days of profitable activity. Do not simulate elapsed time as live evidence. Review economics after three independent buyers and repeatability after ten. Record insufficient evidence honestly.

Give a go/no-go decision for each operating mode, ranked blockers, exact next owner actions, a rollback plan and the smallest next improvement. Do not activate production, contact customers, spend or deploy.
```
