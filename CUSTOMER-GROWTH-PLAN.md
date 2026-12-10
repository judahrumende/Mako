# Archipelago customer growth plan

Research date: 7 December 2026. Implementation proposal.

Read [Proving customer demand for Archipelago](DEMAND-VALIDATION-PLAN.md) before implementing C1 through C7. It incorporates new direct competitor evidence, buyer-request research, and specific experiment gates. It refines C1, C2, C3, C6 and C7 without introducing a parallel sales system.

## Decision

Make Archipelago earn its first ten independent, paying, satisfied customers before it spends heavily on acquisition or builds a larger software business. Keep the existing [cash-first growth strategy](REVENUE-GROWTH-STRATEGY.md), including its 17 business methods, protected reserve, paid-work checks, and reinvestment limits.

The proposed change is an evidence-based customer acquisition and retention system. It connects market research, qualified buyer requests, versioned offers, simple billing, verified delivery, customer feedback, and actual profitability. Chief of Staff recommends the next action using those records. It does not invent prospects, consent, revenue, or profit.

Start with a narrow service that the existing software can deliver. The first candidate is supplier price-change control for distributors: catch changed, added, and removed items before a buyer imports a supplier price list into their inventory system. Test the service with independent buyers and partners. If the buyer already solves the problem well, choose a different eligible opportunity. Ten customers is a commercial milestone, not a forecast or a promise.

Implementation order:

```text
C1 Customer and demand evidence
C2 Versioned offers and deterministic quality
  C1 + C2 -> C3 Acquisition and partner distribution
              -> C4 Invoice and settlement integration
              -> C5 Customer success and renewals
              -> C6 Per-order and per-agent profitability
              -> C7 Continuous experiments and Chief decisions
```

C1 and C2 can start independently from the same verified baseline. C2 builds the comparison contract and order verifier; C3 connects their new terms to Sales. C3 through C7 land sequentially because their changes share Sales, Finance and growth state. The direct bank invoice flow remains available throughout, so first-customer discovery need not wait for card settlement integration. The owner reviews the interaction changes in C1 through C7 before release. Public distribution, merchant live activation, and new paid channels require their own authorization.

## 1. What exists and where it falls short

The running workspace was checked on 7 December 2026. It returned zero agents, prospects, sales orders, accepted receipts, and OnlinePay invoices. The shared business MCP connection and inbox were disconnected. Growth was at stage 0 and operating funds were unconfigured. There is no live customer acquisition or retention evidence yet.

The current software baseline passed 18 tests across seven Vitest files under Node 22: `growth-capital-hardening.test.ts`, `growth-review.test.ts`, `growth-policy.test.ts`, `growth-pilots.test.ts`, `business-mcp-sales.test.ts`, `onlinepay.test.ts`, and `report-order-pay-gate.test.ts`. The new phases have not started.

| Existing code | Reuse | Gap |
| --- | --- | --- |
| `src/sales.ts`, `src/dashboard/sales-service.ts` | Leads, permission, replies, exact approved invoices, repeat orders, 14-day demand tests. | No canonical organization account across referrals and channels, versioned experimental offer, sourced competitor record, or complete conversion history. |
| `src/integrations/business-mcp.ts`, `business-sales.ts` | One shared Tavily search and AgentMail session, capped paid operations, dedicated inbox, ambiguous-send recovery. | One fixed business search per day. Discovered organizations are not buyer requests. No proved distribution channel or underlying merchant eligibility. |
| `src/skills/supplier-export.ts`, `catalog-report.ts`, `src/orders.ts` | Deterministic comparison of identical SKU identifiers, verification, and exact active bank-payment checks. | Input schema assumes USD, two columns and matching units. No typed currency or mapping approval. Verification proves the comparison, not the buyer's eventual cost saving. |
| `src/dashboard/onlinepay.ts`, `public/workspace-onlinepay.js` | Hosted card, Apple Pay and Google Pay checkout with a compact Pay action and captured-sale reconciliation. | Standalone card invoices are not linked to accepted sales report orders or actual net bank settlement. |
| `src/growth-pilots.ts`, `src/growth-policy.ts` | Paid digital product and metered monitoring pilots with recent renewal requirements. | No systematic record of customer outcomes, loss reasons, satisfaction, support hours, or cohort-level renewal economics. |
| `src/growth-accounting.ts`, `growth-cost-sources.ts`, `manual-finance.ts` | Actual accepted receipt contribution, cumulative reinvestment, worker allocations, cost-source fingerprints, separate currencies. | Owner reconciliation is largely aggregate. No complete allocation of transaction fees, acquisition work and shared costs to individual orders or agents. |
| `src/agent/local-loop.ts`, `src/business-playbook.ts`, `src/dashboard/business-review.ts` | Chief-only sales and growth tools, funded worker proposals, payment rechecks, cost ceilings. | Decisions need more specific opportunity evidence, measured capacity, recurring customer outcomes and channel profitability. |
| `src/dashboard/public/workspace-sales.js`, `workspace-growth.js`, `workspace-onlinepay.js` | Owner can approve real draft messages and payments and see growth stage. | Too much operational detail for first-customer work. Lead with the next customer decision. Keep settings and financial evidence under disclosures. |

Preserve existing agents, provider chains, local data, backed-up records and legacy payment flows. The previous six-stage implementation is the foundation; this plan extends it rather than repeats it.

## 2. Market research and positioning

The [Australian Bureau of Statistics August 2026 release](https://www.abs.gov.au/statistics/economy/business-indicators/counts-australian-businesses-including-entries-and-exits/jul2022-jun2026) reports 2,814,778 actively trading businesses at 30 June 2026. Of these, 996,203 employed people. Wholesale trade business counts grew 0.5% during 2025–26. Those figures describe a broad market, not Archipelago's reachable buyers, expected sales, or market share.

The [Australian Government market research guide](https://business.gov.au/marketing-and-advertising/do-market-research) recommends research into customers' problems, buying habits, willingness to pay, competitors, and product testing. [YC's first-ten-customer guide](https://www.ycombinator.com/library/SF-how-to-get-your-first-10-customers) argues for understanding where buyers actually find services and using specific introductions. [YC's early traction advice](https://ycombinator.com/library/4D-part-iv-traction) supports delivering a limited solution and learning directly from initial users. Apply these principles to authorized customer conversations and paid tests, not automated unsolicited sales.

### Competitors and substitutes

| Alternative | Observed evidence | Consequence for Archipelago |
| --- | --- | --- |
| Excel and Power Query | [Microsoft Merge queries](https://support.microsoft.com/en-us/excel/merge-queries-power-query) supports matching tables and full outer joins. A business can compare two price lists with its existing spreadsheet tools. | A generic comparison is easy to substitute. Sell a checked, ready-to-review exception report and a repeatable process only where the buyer values help more than doing it themselves. |
| Cin7 Core | [Supplier configuration](https://help.core.cin7.com/hc/en-us/articles/12047242513039-Configure-product-suppliers) supports exporting supplier prices, editing CSVs, and importing updates. [Public pricing](https://www.cin7.com/pricing) lists Standard from USD 349/month for new customers, excluding taxes. | Existing ERP users are potential customers or competitors. Verify whether the platform already performs the required comparison and review before imports. Never present an audit as equivalent to a full inventory system. |
| Unleashed | [Supplier management](https://www.unleashedsoftware.com/product/purchase-order-software/supplier-management) supports central supplier price lists, quantities, discounts and currencies. [Australian pricing](https://www.unleashedsoftware.com/en-au/pricing) covers multiple broader inventory capabilities. | Quantities, discounts and currencies are important. Two-column USD data is too narrow for some real buyers. Extend only validated input formats. |
| Freelance comparison and data entry | A public [supplier PDF-to-Excel request](https://www.upwork.com/freelance-jobs/apply/Data-Entry-Specialist-200-Product-Records-from-Supplier-PDFs-into-Excel_~022119796990652020692) posted on 9 November 2026 lists $15 for 1,200 rows, and shows many proposals. A [Shopify CSV comparison service](https://www.upwork.com/services/product/development-it-shopify-csv-comparison-change-report-data-reconciliation-2077239128360505333) advertises summaries and row-level changes. | Adjacent demand exists and competition can be inexpensive. The $15 request is not evidence of an appropriate price for an AUD 299 audit. Avoid competing for generic data-entry work at prices below actual costs. |
| ERP implementation and bookkeeping partners | [Cin7's partner program](https://www.cin7.com/partner-program) and [accounting partner network](https://www.cin7.com/launching-cin7-accounting-partner-network) show an established implementation and support channel. | A partner with existing customer trust is a plausible distribution channel. Test whether a specific partner wants pre-import quality checks for its customers. Do not claim affiliation or a referral commission without an agreement. |

These observations support the existence of inventory price-list workflows and competing solutions. They do not establish demand or willingness to pay for Archipelago. Revalidate product facts and prices before quoting comparisons publicly.

### Initial segments, in order

| Candidate | Buyer problem to validate | Best initial channel | Stop if |
| --- | --- | --- | --- |
| Small industrial, electrical, plumbing, packaging or parts distributor | Repeated supplier price updates require manual review, and wrong updates cause expensive corrections. | Existing introduction, buyer-requested quote or partner introduction. | Buyer already has a reliable review, cannot provide matching authorized data, or values the work below its cost. |
| Inventory software implementation or bookkeeping partner | Customers need reliable pre-import checks or periodic clean-up while migrating data. | Owner-approved partner conversation with explicit permission. | Partner expects full unpaid consulting, modifications to live inventory, or unsupported integrations. |
| Small online merchant or wholesaler with an open CSV reconciliation request | Current catalogs differ from supplier sources, and the buyer wants a clear exception list. | Official request or funded fixed-scope marketplace contract. | Price, platform terms, file access, or required capabilities make the job uneconomic. |

Prefer whichever segment has a reachable, authorized buyer with a recent costly problem. Do not fund all three simultaneously. Keep public searches for organizations and opportunities separate from permission to contact them.

### Validate value before price

Ask a willing buyer:

1. When did you last receive a supplier price list?
2. What steps did you use to review and import it?
3. How long did those steps take, and who checked them?
4. What errors or changes did you find? What did correcting them cost?
5. What software or other provider already handles this?
6. How often do you repeat this task?
7. Who approves spending? What would a useful paid report include?

Capture facts as dated buyer statements or owner-observed evidence. Record estimates as estimates. If the buyer provides quantities and confirms their basis, compute cost exposure from actual matched deltas and quantities. An estimated exposure is not an actual saving and must not be used as a testimonial.

The AUD 299 initial audit price is a test. If time alone is the benefit and buyer labor costs AUD 60/hour, the buyer needs approximately five hours of avoided work merely to match the price. A buyer with a simpler spreadsheet workflow may have no reason to buy. Repeated expensive corrections, uncertainty before a production import, or an urgent approved migration may offer greater value. Obtain evidence before promising any of these.

## 3. First-ten-customer operating plan

### Readiness

Use one Chief of Staff and the existing shared business tools connection. Keep Luna as primary inference and the authorized ChatGPT plan as backup. The per-agent USD 10 monthly API cap is an inference limit, not a separate grant of spending money. Do not create additional agents until there is a paid backlog and funded capacity.

The owner verifies business identity, invoicing and receiving bank information. Connect the shared MCP, approve its allowance, and create the business inbox. Use the existing practice comparison and an approved synthetic output as the demonstration. Activate OnlinePay only when the merchant has approved live use and card settlement integration has passed its checks. Direct bank payment remains available before then.

The first 14-day test keeps the AUD 20 starting-funds recommendation, including AUD 10 protected reserve and up to AUD 10 operating risk. Source current provider charges before approving that risk. In the current adapter, prices are represented in USD mills. One inbox plus 14 basic searches and ten outgoing messages would reserve USD 2.132 at the currently encoded tool rates. This excludes tax, exchange rates, platform fees and inference. It is an illustrative allowance, not proof of actual provider billing or a recommendation to send ten messages regardless of consent. Do not spend the full model allowance merely because it exists.

### Acquisition channels

[Business.gov.au's customer acquisition guidance](https://business.gov.au/news/5-ways-to-reach-new-customers) lists networking and partnerships among legitimate methods. Archipelago should make those activities easier rather than manufacture a large contact list.

| Channel | What the system builds | Human decision | Cost and evidence |
| --- | --- | --- | --- |
| Owner introductions and referrals | One-page offer, synthetic sample report, interview questions, referral code and copyable enquiry address. | Share the material through an existing permitted relationship or ask for an introduction in person. | No extra account. Track actual referral, permitted contact, quote, and payment. |
| Implementation partners | Partner research notes, short scope and sample, suggested cooperation terms and a review of customer fit. | Request an introduction through a permitted channel. Agree the exact scope and terms if the partner is interested. | No assumed commissions. Track independent introduced organizations and actual contribution after any approved fee. |
| Buyer-initiated enquiries | Dedicated shared AgentMail inbox, reply drafts and qualification review. | Approve the actual response and recipient. | Use the existing capped allowance. Track enquiry to qualified offer, not open rate or search volume. |
| Open requests for work | Source, deadline, buyer-requested deliverable, required skills, allowed response channel and estimated price floor. | Approve a response only via the platform or channel specified by the requester. | Optional account only if justified. No automated bids. See [Upwork fixed-price protection](https://support.upwork.com/hc/en-us/articles/211063748-How-payments-for-fixed-price-contracts-work) and [automation policy](https://support.upwork.com/hc/en-us/articles/43342677368467-Use-bots-and-other-automation-properly). Funded milestones and withdrawable cash are distinct states. |
| Useful content and public offer page | Owner-approved static offer and synthetic comparison with an enquiry call to action. | Approve sharing or separately approve public hosting. | No paid advertisements initially. Measure attributable enquiries and actual sales. Do not expose the local dashboard or claim localhost content is public. |
| Public tender requests | Record open, relevant requests and original eligibility terms using read-only sources. | Decide whether a tender is worth the time and submit via the official process. | [AusTender guidance](https://help.tenders.gov.au/getting-started-with-austender/information-made-easy/how-the-government-buys) confirms public approaches to market. Long procurement cycles make this a lower-priority source for AUD 20 initial capital. |

Keep one combined, approved discovery budget and at most one scheduled public search per UTC day initially. Change the fixed search plan to a bounded set of purpose-specific queries: general market research, competitor facts, partner research, and open buyer requests. Each query must belong to an approved test. Do not create an unrestricted model-driven search loop or infer consent from a public address.

AgentMail [explicitly prohibits cold outreach](https://docs.agentmail.to/knowledge-base/cold-outreach). [ACMA's Spam Act guidance](https://www.acma.gov.au/avoid-sending-spam) requires consent, sender identification and unsubscribe handling. It also says that an electronic message asking for consent is itself a marketing message. The product will require recorded explicit or customer-initiated permission for the relevant reply, rather than attempt to infer permission from public listings. Preserve opt-outs across channels. Stop on confirmed bounce or complaint; check supported AgentMail tools before adding provider-level suppression or event ingestion. Do not bypass provider restrictions by switching mailboxes.

### One bounded sales test

The goal of the initial test is ten qualified conversations and at least one independently paid, accepted delivery. Count unique independent organizations, not contacts or messages.

| Test outcome | System recommendation |
| --- | --- |
| No reachable permitted buyer conversations | Stop paid discovery when the limit or date is reached. Ask the owner to resolve the distribution constraint, instead of researching more companies. |
| Buyers talk but cannot provide a compatible sample | Record a data-format objection. Consider a versioned format change only after verifying representative inputs and obtaining buyer approval. |
| Qualified buyers reject the price | Record their exact objection and current alternative. Test a revised scope or price only if it covers the measured costs. |
| Buyer accepts but does not pay | Track the accepted quote separately. Check invoice, payment and agreed terms; do not count it as revenue. |
| Paid delivery succeeds | Record payment, verified artifact, actual costs and buyer acceptance. Ask about the future workflow within the agreed conversation scope. |
| Buyer wants repeat work | Issue a fresh, separately approved paid monitoring offer. Do not count its first purchase as a renewal. |

Stop after ten qualified offers with no acceptance, the approved loss limit, or 14 days. A fresh test must name a changed assumption and receive approval. Do not run indefinite unpaid acquisition experiments. Existing funded work is handled first.

First-customer milestone: one paid and accepted customer. Replication milestone: three independent paying organizations with comparable verified deliveries. First-ten milestone: ten distinct, externally paying organizations with accepted work, no duplicate test payments, and classified acquisition and delivery costs. If ten customers cannot be reached economically, stop or change the offer. Ten is a target for learning, not proof of statistical conversion.

### Why not build all sales automation immediately?

The bottleneck might be the channel, price, buyer urgency, data compatibility, or trust. Each needs different treatment. An automated sales sequence cannot solve a missing permission or a product with no value. Automate preparation, evidence capture, and deterministic fulfillment first. The owner still provides genuine introductions, confirms the buying terms, and approves communication. The system earns more autonomy over bounded tasks only after the specific workflow is proven.

## 4. Offer and product development

Start with these existing offer hypotheses. The local paid monitoring pilot differs from the first service offer.

| Offer version | Initial terms | What unlocks the next version |
| --- | --- | --- |
| Supplier audit | AUD 299 for one supplier, matching CSVs, up to 1,000 rows each, exact changed, added and removed SKU report. Current data format is USD only. | Validated AUD inputs, customer-approved mapping, actual acceptance, positive contribution and repeated requests. |
| Repeat monitoring service | AUD 249 for one fresh comparison in an individually prepaid UTC calendar month. | Multiple independent repeat customers, recent accepted periods and measured delivery economics. |
| Digital kit | AUD 39 synthetic CSV examples and tested workflow. | Existing three-delivery and two independent paid-preorder gates, rights, refund cover and demand for self-service. |
| Metered monitoring pilot | AUD 249 for up to four accepted comparisons in the agreed month, separate scope and quota. | Existing software eligibility, a funded design partner, measured full-period contribution and reliable delivery. |
| Custom implementation | Fixed scope, acceptance test and funded milestone; price quoted using actual proposed cost. | One buyer specifically needs a supported extension and funds it. No broad unlimited support promise. |

### Quality and buyer trust

The present `compareSupplierExports` outputs `sku-unit-price-usd-v1`. A synthetic two-file probe produced three change rows. The code has no input currency field, so an AUD list could be mislabeled if the user selects the wrong scope. This is a valuable immediate product gap for Australian buyers.

Introduce a versioned comparison contract with explicitly selected currency, unit, supplier, file mapping, row limit and normalization version. Start with matching AUD or USD, not automatic FX conversion. The owner and buyer must agree the mapping. Keep old v1 USD orders and their hashes readable. New fingerprints bind the approved terms to both raw or canonical inputs and the verifier version.

The delivery process checks:

- Source files, consistent currency and unit, valid price precision, duplicate/missing/invalid identifiers and row counts before accepting payment.
- A deterministic report, one output row per real changed, added or removed identifier, correct integer cents and appropriate currency in the UI.
- Unchanged input files, report hash, input and scope version, and verified independent recomputation before release.
- Delivery on the agreed date, only to the authorized customer. Record corrections and actual acceptance separately from sending the report.
- Customer-specific files stay isolated. Use only synthetic or explicitly licensed and consented examples in public material. Do not upload private supplier records to tools beyond the approved task.

[NIST's Generative AI Profile](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf) recommends checking output sources and known ground truth. Reuse the deterministic verifier instead of spending inference credits to check arithmetic. Model help can draft explanations or summarize customer evidence, but cannot override price calculations, reported acceptance, payments, or publication permission.

The customer receives a short, useful artifact and a clear path to correction. Do not promise error-free results across unsupported CSV formats or that a detected price change necessarily caused a real loss. [ACCC consumer guarantees and misleading-claims guidance](https://www.accc.gov.au/consumers/buying-products-and-services/consumer-rights-and-guarantees) and [small business responsibilities](https://www.accc.gov.au/business/small-business/small-business-toolkit/rights-and-responsibilities-of-your-small-business/small-business-rights-and-responsibilities) support due care, agreed purpose, fair remedies and truthful claims. Check applicability and preserve statutory rights. Never make up customer endorsements.

## 5. Billing that connects to actual work

The previous Billing redesign provides a short invoice list with a Pay button. New checkout requests include card, Apple Pay and Google Pay. Westpac's hosted page handles payment data; device wallets can reuse saved cards where supported. Live availability remains to be verified.

Today the card invoice ledger and the supplier-report bank order ledger are separate. A card capture alone does not fund an audit job. Closing this gap is a high-value improvement because buyers may prefer card payment to manual transfers.

Westpac [describes Pay by Link](https://merchants.westpac.com.au/onlinepay/docs/payment-link-api) and [publishes its OnlinePay terms](https://www.westpac.com.au/business-banking/merchants-and-payments/online-payments/onlinepay), including a published 1.4% Visa/Mastercard transaction rate and possible chargeback fees. Actual merchant pricing and settlement timing depend on the agreement. [OnlinePay settlement reports](https://merchants.westpac.com.au/onlinepay/docs/settlements) group transactions into batches, and [transaction report exports](https://merchants.westpac.com.au/onlinepay/docs/exporting-reports) provide CSV evidence. A bank payout can differ from the invoice gross amount because of fees, refunds and other adjustments. [Westpac chargeback guidance](https://www.westpac.com.au/business-banking/merchants-and-payments/manage/guide-to-chargebacks) explains dispute reversals.

Design invoice state and payment state independently. An accepted quote generates one durable invoice for the agreed customer, offer version and amount. If the owner chooses card payment, create one bound hosted checkout attempt. Reuse the same reference after ambiguous requests and prohibit a second payable attempt until the original is confirmed closed. The customer gets an approved short invoice with one Pay link. When a card is captured, show **Card paid** and **Awaiting settlement**. Do not also show a still-payable bank route for the same invoice without a deliberate reconciliation plan.

Only exact captured gross payment plus attributable, active settlement evidence can authorize report work. Store the actual bank deposit once, match the merchant statement's batch and transaction IDs, and allocate gross amount, fees, adjustments and net proceeds to the order. Verify that allocations sum to the actual bank deposit. The current exact direct-transfer gate remains unchanged. Never insert a fictional full-price bank receipt for a net card payout or credit both the card capture and bank deposit as revenue. An unmatched, partial, duplicated or reversed settlement holds the order and growth capital for review.

Use the existing hosted checkout and a small local merchant settlement import, initially owner-reviewed. Decline automatic recharges or new card-on-file contracts until there is verified demand, appropriate merchant tokenization and recorded consent. Wallets provide low-friction repeat payments without a separate card-storage system.

The invoice should also be legally usable. [Business.gov.au invoicing guidance](https://business.gov.au/finance/payments-and-invoicing/how-to-invoice) distinguishes ordinary invoices and tax invoices. Record verified business name, ABN, contact details, issue date, customer, unique reference, line items, payment terms and applicable GST status. Show the essential total and Pay action first, with invoice details available as a printable document. The owner confirms tax status instead of the agent guessing.

## 6. Retention and customer success

For each accepted report, record the buyer's expected next price update, preferred channel, and permission for any reminder. Record their acceptance, correction requests, support time and outcome evidence. A customer may buy once without needing recurring work. Do not present that customer as a failed subscription.

When a customer explicitly requests the next period, draft one bounded monitoring offer. Before its due date, show the pending file or payment decision. At the end of the period, summarize actual reports used, actual changes, support time and buyer feedback. Offer a new prepaid period only if permitted. No automatic recurring card charge, no manufactured renewal, no repeated unsolicited reminders.

Track three separate questions:

- Did the customer accept the initial paid work?
- Did the customer return when the same problem recurred?
- Was the repeat purchase profitable after actual support and acquisition costs?

[ChartMogul's retention definition](https://chartmogul.com/saas-metrics/nrr) measures revenue retained from the same customer cohort over time. [Stripe's cohort analysis guide](https://stripe.com/resources/more/saas-cohort-analysis) similarly recommends tracking actual retention, recurring revenue and realized customer lifetime value by cohort. Archipelago should use these definitions when there is enough evidence. Early one-off reports and first-time monitoring purchases are not recurring subscription revenue.

For the first ten customers, record counts and reasons rather than statistically unreliable rates. For instance, if eight buyers become due for a follow-up and four independently pay for the next period, record four of eight due customers renewed. Do not include buyers whose next period has not yet occurred. Keep the existing growth software gate: three independent buyers, two customers each pay for two of the last three completed periods including the most recent, and at least 65% measured contribution. Tighten that gate to use actual period-level economic costs once C6 is available. Honor existing funded contracts even if growth eligibility downgrades.

## 7. Measure actual business economics

Use integer cents and explicit currency. Direct bank deposits, card gross receipts, payment processing fees, refunds, merchant net settlements, and taxes each have different purposes. Keep separate source IDs and reconcile every actual amount once. Use verified AUD conversion evidence for USD expenses. An unresolved charge blocks new discretionary allocation; unknown subscription cash costs remain explicitly unresolved.

| Measure | Definition |
| --- | --- |
| Qualified buyer conversations | Unique independent organizations with recorded permission, relevant problem and real buyer context in a test. |
| Qualified-to-paid conversion | Independent organizations with real settled orders divided by organizations that received a relevant approved quote in the same matured test cohort. Report the numerator and denominator. |
| Customer acquisition cost | Actual acquisition cash expenses plus owner or worker sales labor at an agreed economic rate, divided by new independent paid customers attributed to that test. Unknown or zero denominator means unavailable. |
| Order contribution | Accepted, settled gross attributable sale less refunds, fees, pass-through tax, actual acquisition allocation, direct expenses and economic delivery/support/rework labor. Consistently classify acquisition labor once. |
| Contribution margin | Order contribution divided by net accepted sale basis. Separate cash and noncash labor views. |
| Agent contribution | Actual attributable accepted order contribution assigned once to accountable worker or shared according to an approved split. Shared management overhead is allocated once or retained as fleet overhead. |
| Contribution per constrained hour | Actual contribution divided by recorded owner and delivery-review hours for the same scope. Report unavailable for missing or zero time. |
| Actual repeat revenue | Payments for completed recurring service periods. A renewal is a second paid period for the same buyer and product; distinguish reactivation and new buyers. |
| Realized customer value | Sum of actual attributable contributions over the customer's observed lifetime, less their acquisition cost if it was not already allocated. Do not extrapolate speculative lifetime value from one purchase. |
| Delivery quality | On-time accepted deliveries, correction requests, refund amounts, severe errors and real review minutes, with denominator shown. |

Map inference usage rows to the originating job and order or acquisition test where possible. Pin the job, worker, offer and cost source at creation. Owner-entered costs include a stable bank or statement source ID, date, currency, actual or estimated status and allocation evidence. Unallocated shared overhead remains visible; do not assign the entire fleet revenue to multiple agents. Reconcile source costs with the existing `growth-accounting.ts` tables and existing paid purchase ledger, rather than introducing another balance. Estimated forecast values stay in proposals and never unlock spending.

The owner should see just one next action and a few key measures on the default Growth screen: first-ten-customer progress, accepted receipts, contribution, current reinvestment and existing customer obligations. The details disclosure contains cohort counts, evidence, cost sources and experiment history.

### Illustrative economics

These scenarios are calculations, not measured business results or revenue predictions. They use the existing AUD 299 and AUD 249 test prices, an illustrative published 1.4% card fee rounded to cents, AUD 60/hour economic labor, and invented other costs. Taxes, fixed overhead, actual chargebacks and any verified exchange-rate variation are additional considerations.

| Scenario | Price | Acquisition | Labor | Other direct/support | Card fee | Contribution | Margin |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Audit, half-hour review | 299.00 | 25.00 | 30.00 | 12.00 | 4.19 | 227.81 | 76.2% |
| Audit, 2.5-hour review | 299.00 | 25.00 | 150.00 | 12.00 | 4.19 | 107.81 | 36.1% |
| Monitoring, one hour total | 249.00 | 0.00 | 60.00 | 13.00 | 3.49 | 172.51 | 69.3% |
| Monitoring, two hours total | 249.00 | 0.00 | 120.00 | 13.00 | 3.49 | 112.51 | 45.2% |

The same sale price can produce very different results. The latter audit and monitoring scenarios fail the 65% target for software expansion. Record actual review time and support costs. Do not sell an unlimited service at a low price.

At an assumed qualified-offer-to-independent-paying-customer rate of 5%, 10%, 20% or 30%, ten customers would require 200, 100, 50 or 34 qualified offers respectively. These are arithmetic illustrations, not observed rates. The counts demonstrate why a raw list of ten businesses is not a ten-customer pipeline. Zero sales is a valid outcome. Small cohorts are too noisy for confident conversion estimates.

If ten separate businesses paid AUD 299 for their first audit, gross receipts would be AUD 2,990. If ten, forty or one hundred customers each actually paid AUD 249 every month, monthly gross receipts would be AUD 2,490, AUD 9,960 or AUD 24,900, respectively. These examples exclude expenses, churn, refunds, tax and payments not collected. They are not forecast sales or permission to hire.

Use the existing 25% profit-based reinvestment rule. Paid discretionary purchases continue consuming the cumulative allowance after payment. If a channel consumes capital without generating accepted, profitable orders, stop it. Fund the next small experiment from reconciled surplus, then increase the approved allocation only after its measured results justify it.

## 8. Continuous experiments and Chief of Staff decisions

Replace the mutable demand-test hypothesis with a durable test version. Keep past runs and their outcomes. A test includes market, channel, approved source rules, offer version, planned question, budget and deadline, sample/offer limit, and success/stop predicate. The owner approves the test before any paid operations. A different test version is required to change price, market or channel.

Examples of sequential tests:

| Test | Hypothesis | One changed variable | Decision |
| --- | --- | --- | --- |
| T1 | Matching price-list audit is urgent enough for a paid purchase. | Initial reachable segment and AUD 299 offer. | At least one settled and accepted purchase supports another small test. No acceptance after ten qualified offers or the cap means stop. |
| T2 | Qualified partners can introduce suitable buyers at a lower actual acquisition cost. | Distribution channel only, same offer. | Compare qualified-conversation, paid-customer and contribution counts. Do not make a winner from one closed transaction. |
| T3 | Australian buyers need matching AUD exports. | Input format only, same validated outcome. | Verify actual requested compatibility and deterministic outputs; price for any additional review. |
| T4 | Repeat monitoring reduces review burden for satisfied buyers. | Repeat-service offer to customers who request it. | Record first paid periods, actual repeat periods and economic support costs. |
| T5 | Customers prefer self-service or a specific metered interface. | Proposed product interface only, after prior gates. | Obtain funded design partners or preorders. Verify installation and accepted output before scaling. |

Use no more than one acquisition test initially. The completed results include reachable buyers, qualification evidence, cost by source, accepted purchases, loss reasons and actual constraints. Chief of Staff reads a bounded summary and recommends continue, change, pause, or fulfill existing work. Deterministic rules compute metrics and enforce caps. Use model reasoning for actual buyer statements and tradeoffs, not repeated arithmetic reviews or fabricated market scores.

Priority order for Chief's next action:

1. Refund, payment anomaly or outstanding funded customer obligation.
2. Customer acceptance or correction due.
3. Renewal or specific requested quote with current permission.
4. Bounded discovery or partner opportunity in an approved test if funds remain.
5. Owner cost reconciliation and a decision to continue, change or stop.
6. New worker or scalable product proposal only if actual demand, measured capacity, verified cost and capital gates all pass.

Keep Chief's existing read-only access to fleet-level sales evidence. Workers receive only their assigned order scope, files, approved instructions and relevant verified evidence. No new worker-to-worker access or autonomous purchase/publication authority. Do not have the model evaluate its own work as the acceptance gate.

## 9. Data model and source ownership

Prefer one normalized extension to the existing sales and growth stores over a parallel CRM, parallel billing ledger, or arbitrary model-generated JSON as commercial authority.

| Record | Authoritative fields and relationships |
| --- | --- |
| Organization | Durable independent customer ID, approved name, verified identity evidence, aliases and linkage to existing lead records. An external ABN is optional where relevant and verified. |
| Permission | Organization/contact, scope, source, recorded date, expiration or withdrawal, original mailbox, evidence reference and applicable channel. Preserve existing suppression even if organization names merge. |
| Research evidence | Source URL, retrieved date, claim excerpt, type (market fact, competitor, partner or buyer request), status (unverified, checked, expired), price/currency if applicable, and what the claim cannot establish. |
| Demand test | Stable version ID, approved owner loss and time limit, source/channel scope, selected segment, offer version, expected observation, events, and terminal decision. |
| Offer version | Supported method, fixed deliverable, mapping/verifier version, price and currency, scope, acceptance test, due date, actual cost ceiling, refund/support terms. |
| Quote and order | Existing acceptance and payment records linked to organization, test, offer version and exact buyer evidence. Immutable accepted terms. |
| Payment attempt and settlement allocation | Existing invoice ID, hosted checkout ID, actual transaction/batch/statement IDs, gross and net amounts, fee, refund/reversal evidence. Original bank ledger owns cash receipts. |
| Delivery outcome | Input/output fingerprint, verifier result, accepted or corrected state, actual acceptance evidence, time, outcome and customer permission for follow-up. |
| Cost attribution | Source transaction or approved time record ID, currency, actual amount, verified conversion, order/test/worker allocation, shared cost and reconciliation state. |

Derive funnel status from actual events and unique identities. Do not mark a company qualified simply because an agent found its website. Do not mark an order paid from a model output, a quote, a checkout link or an unverified card status. Corrections append evidence with a reason and preserve the original record. Keep stable IDs for retries. Migrate current lead and order history without reissuing invoices or changing paid artifacts.

Check [OAIC small business guidance](https://www.oaic.gov.au/privacy/privacy-guidance-for-organisations-and-government-agencies/organisations/small-business) for applicable privacy obligations. Minimize contact and customer data, document retention and deletion rules, preserve necessary finance records, and never include customer data or credentials in public samples. Existing local isolation and private connection-file exclusions continue to apply.

## 10. Implementation checklist

Implementation and verification status (December 7, 2026):
see [the implementation record](.audit/customer-growth-implementation.todo.md)
for fixture results and outstanding acceptance criteria.

Each phase is one independently reviewable change with its own runnable evidence. Use Node 22. Establish the actual current working-tree baseline first; considerable source remains uncommitted against upstream Automaton, so a bare upstream checkout is not a valid comparison. Use separate disposable fleet state and a verified source snapshot or worktree for each phase. Do not overwrite the owner's untracked changes. Use the project [verify skill](.claude/skills/verify/SKILL.md), existing fixtures, browser tests and the payment-gate invariant.

The performance criteria below are proposed limits for future checks, not measured benchmarks. Record trunk median and p95 over 20 warm requests with the same fixture size before changing a phase. A local summary or list read must add no more than 100 ms to median latency or 200 ms to p95. Use 100 organizations and 100 orders for ordinary reads, then check 1,000 rows for lists that can grow. No network call on a status-page read. For comparisons, use the same 1,000-row synthetic files; reject new format work that increases median deterministic comparison time by more than 50% without a demonstrated need. For queueing and billing, exact action counts matter more than speed: no extra paid operation when replaying a successful request or checking an unchanged state.

### C1. Customer identity and evidence

- [ ] Depends on current source only. Files: `src/sales.ts`, a focused customer/demand-evidence module in `src/`, `src/dashboard/sales-service.ts`, `src/dashboard/public/workspace-sales.js`, `workspace-sales.html`, related tests.
- [ ] Introduce stable organization identities and explicit evidence records. Migrate existing leads, opt-outs, messages and order history. Record qualified interviews, open requests, verified competitor facts, channel, actual objections and consent scope/expiry separately.
- [ ] Persist test versions and close reasons. Do not rewrite a prior hypothesis to make a failed test look successful.
- [ ] Result: Sales shows a short next-action list with an owner-approved qualification workflow, and a dated source history behind a disclosure.
- [ ] Unit verification: repeat customer across two contacts and sources counts once; stale permission, opt-out, conflicting organization evidence, duplicate imports, missing buyer evidence, and failed test history are preserved correctly.
- [ ] Live fixture: add two public organization records, link them with owner evidence, qualify a real fixture enquiry, record a loss reason, close a test, reopen after a new hypothesis. Browser and API both show one organization and the correct history. A search result alone produces no sendable contact.
- [ ] Performance: Sales list with 100 then 1,000 organizations against the pre-change API baseline; paginate summaries and load one selected history on demand. Apply the shared latency limit. No paid search on GET. Owner reviews the new qualification interaction.

### C2. Versioned offer and quality pipeline

- [ ] Depends only on current source. Files: `src/skills/supplier-export.ts`, `catalog-report.ts`, `src/orders.ts`, `src/order-operations.ts`, `src/dashboard/commercial-work.ts`, `src/dashboard/public/work.js`, `workspace-ui.js`, offer definitions in new focused module, and order comparison tests.
- [ ] Design typed v2 matching AUD and USD inputs with explicit matching supplier/unit/currency, format version, mapping approval and deterministic result. Keep existing USD v1 report format for old records. Pin accepted offer terms and fingerprints; no silent FX or fuzzy matching.
- [ ] Produce short synthetic sample artifact and verified buyer-facing description. Validate comparable files before creating an invoice. Use accurate status messages and actual data. Keep output export safe for spreadsheet readers.
- [ ] Result: buyer can request a compatible AUD or USD audit and receive a deterministic, reviewable report without model arithmetic. Existing USD orders still verify byte-for-byte as appropriate for their pinned format.
- [ ] Unit verification: malformed header, duplicate SKU, invalid precision, differing currency/unit, excessive rows, empty data, out-of-order rows, replay, v1 migration, changed fingerprint and tampered result. Recomputing the same valid input produces the same output.
- [ ] Live fixture: run real practice and accepted-order workflows with representative synthetic USD and AUD files, confirm exact before/after values and report currency, reject mismatch, and verify owner-approved artifact release through the normal flow.
- [ ] Performance: compare the same 1,000-row workload before and after; measure median runtime, allocated memory and identical expected output coverage. Fail a regression above the proposed 50% limit. Owner reviews sample and scope.

### C3. Authorized acquisition and partner workflow

- [ ] Depends on C1 and C2. Files: `src/sales.ts`, `src/integrations/business-sales.ts`, `business-mcp.ts` only for verified permitted tool extensions, `src/dashboard/sales-service.ts`, `workspace-sales.js`, `workspace-sales.html`, `src/agent/local-loop.ts`, relevant sales fixtures.
- [ ] Replace the fixed daily generic query with an approved test-specific search plan. Preserve existing fixed tool allowlist, daily cap, paid allowance and original inbox. Store public findings as research or open buyer-request evidence. Never infer permission to send. Validate source terms before acting on an open request.
- [ ] Create locally exportable concise public offer, synthetic example, introduction draft, enquiry address and optional attribution code. The user can share it without disclosing local dashboard access or client data. Add partner records and actual referral/approved fee evidence. Do not deploy a public intake system in this phase.
- [ ] Result: Chief can present one relevant next opportunity with a reason, scope, channel and evidence. Owner can choose a permitted next step rather than repeatedly comb websites.
- [ ] Unit verification: duplicate searches, spent allowance, expired test, twenty unqualified search results, ambiguous send, reply, opt-out, no-permission prospect, unsupported provider event, and bounce/complaint evidence. No automatic external response to public requests.
- [ ] Live fixture: connect one shared MCP fixture, run approved test search once, receive an enquiry, qualify and draft the exact quote, review and approve the message through Sales. Replay requests, confirm one billed fixture search and one approved send, and confirm public sources generate no sends. Export and inspect static offer example.
- [ ] Performance: compare Sales review and Inbox status with 100 leads and 100 events; use shared latency limits, exact paid request counts, no model call on ordinary status. Owner reviews offer copy, permission and distribution workflow.

### C4. Unified invoice and payment settlement

- [ ] Depends on C3 after C1 and C2. Files: `src/dashboard/onlinepay.ts`, `src/orders.ts`, `src/order-operations.ts`, `src/manual-finance.ts`, `src/growth-accounting.ts`, `src/dashboard/sales-service.ts`, `src/dashboard/public/workspace-onlinepay.js`, `workspace-finance.js`, `manual-payments.js`, payment fixtures.
- [ ] Add verified business invoice details, invoice-to-order linkage, payment attempt and settlement allocation model. Choose a single payable route, pin exact accepted terms, generate one hosted link with owner approval, reconcile Merchant batch and actual bank evidence. Maintain exact direct bank transfer semantics and actual net cash; no synthetic gross bank deposit.
- [ ] Result: customer sees a concise invoice with **Pay**; owner sees card paid, bank settled, or payment needs review. Actual authorized settlement unlocks the correct job once. Hosted checkout handles payment information.
- [ ] Unit verification: short, extra, duplicated, wrong merchant, wrong currency, reused statement ID, ambiguous checkout, expired link, fee-netted batch, multiple invoices in a batch, capture without settlement, refund after capture, chargeback after delivery, concurrent import and reversal. Maintain payment-gate invariant and ensure actual receipts and fees reconcile without double counting.
- [ ] Live fixture: convert an accepted AUD 299 offer into a linked checkout, click its real hosted URL with a browser fixture, check capture, import a batch with accurate fee and net bank receipt, verify funding and report release only after the exact settlement allocation. Reverse a payment before release and confirm it blocks. Exercise existing bank transfer trace and test/live separation.
- [ ] Performance: same 100-invoice status/load probe and 100-row settlement import; one checkout request per invoice and zero extra requests on retry, no provider call on GET. Owner reviews invoice and billing UI. Independent payment correctness review required before release. Live merchant test requires explicit approval and actual settlement statement sample.

### C5. Customer success and repeat orders

- [ ] Depends on C4 and C3; direct bank route supports customer trials before C4. Files: `src/sales.ts`, `src/dashboard/sales-service.ts`, `src/growth-pilots.ts`, `src/growth-policy.ts`, `src/dashboard/growth-service.ts`, `workspace-sales.js`, `workspace-growth.js`, corresponding tests.
- [ ] Record delivery verification, buyer acceptance, correction, feedback, known next update and permission to follow up. Add due customer decisions and cohort linking by offer/customer/period. Add bounded, owner-approved repeat offer and cancellation/refund process. No new recurring billing contract or automatic charge.
- [ ] Result: funded outstanding work and buyer correction requests lead the queue. Existing satisfied buyers can request another separately paid period. Show renewal numerator and denominator only for customers due.
- [ ] Unit verification: distinct buyer vs repeated contact, first purchase versus actual renewal, future period exclusion, missing file, partial usage, refund, cancellation, stale evidence, opt-out, and renewed customer after lapse.
- [ ] Live fixture: deliver a paid audit, record documented outcome, accept new monitoring scope, execute independently paid periods for two customers, confirm due-cohort counts and stop/correction states. Reverse one receipt and verify renewal evidence and availability downgrade while existing unrelated obligations remain visible.
- [ ] Performance: compare Sales and Growth with 100 orders across 12 months and 100 customer outcomes; bounded list reads and a single material review per decision. Apply shared latency thresholds. Owner reviews the customer timeline and repeat flow.

### C6. Actual contribution and per-agent economics

- [ ] Depends on C4 and C5. Files: `src/growth-accounting.ts`, `growth-cost-sources.ts`, `manual-finance.ts`, `src/state/jobs.ts`, `src/agent/worker.ts`, `src/dashboard/growth-service.ts`, `workspace-finance.js`, `workspace-growth.js`, cost and budget tests.
- [ ] Introduce source-linked cost attribution without a duplicate cash ledger. Link the existing inference, MCP, purchase, merchant fee and actual labor evidence to order/test and approved worker. Reserve costs and post actual expenses once. Keep unresolved/estimated costs distinct. Compute customer, channel, order and worker summaries from reconciled underlying records.
- [ ] Result: owner sees real contribution and measured review hours, the current approved allocation, and whether the next paid experiment is affordable. Do not assign one order's gross receipts to multiple agents.
- [ ] Unit verification: direct vs card proceeds, duplicate source IDs, shared cost allocation, USD without verified conversion, zero customers, refundable preorder, closed worker, paid purchase still consumes reinvestment allowance, correction and reversal, missing labor, actual expense exceeding cap and concurrent approvals.
- [ ] Live fixture: pay and accept a test audit, attribute known tool and owner labor cost, reconcile a worker charge and card fee, reload Finance and compare to independently calculated expected cents. Reverse receipt and check that contribution and available growth capital decrease, while previous paid expenses remain. Verify the existing report payment gate.
- [ ] Performance: same 100 then 1,000 orders and expense records; compare Finance summaries to pre-phase median/p95 and memory, with no network requests on read. Measure complete source allocation, not merely returned response length. Owner reviews cost reconciliation and per-agent display.

### C7. Experiments and Chief of Staff operating loop

- [ ] Depends on C3 and C6. Files: `src/growth-policy.ts`, `src/business-playbook.ts`, `src/dashboard/business-review.ts`, `src/dashboard/growth-service.ts`, `src/agent/local-loop.ts`, `src/local-config.ts`, `src/supervisor.ts`, `src/dashboard/public/chief-forecast.js`, `workspace-pages.js`, `workspace-growth.js`, related approval and scheduling tests.
- [ ] Compute each test result from authoritative customer, payment, quality, capacity and cost records. Use the existing local deterministic growth review rather than paying for repeated numerical reasoning. Queue bounded review only on material changes requiring judgment. Enforce budget/time/qualified-offer stop rules across restarts and dispatch.
- [ ] Rank one profitable funded next action before speculation. Preserve existing imposed USD ceilings and paid-worker reservations. Proposals must identify actual relevant evidence, an available worker or excess backlog, actual currency conversion and bounded loss. Recheck at approval and dispatch. Never unlock software or other methods based on a model's claimed forecast.
- [ ] Result: Home has one actionable recommendation and a compact first-ten-customer progress view. Details explain customer evidence, active test, existing obligations, and remaining capital. The owner can close or change a hypothesis without navigating dense settings.
- [ ] Unit verification: no sale, ten rejected qualified offers, no permitted channel, test expiration, three paid customers, a misleading high-profit forecast, stale renewal, high review cost, reversed invoice, repeated event, concurrent approval and cost reconciliation. No extra paid inference on unchanged deterministic status.
- [ ] Live fixture: progress the real UI through an active test, one paid customer, a new hypothesis after failure, two repeat customers, and verified eligible product growth. Confirm no extra worker or purchase after reversal, stale review, or exhausted cap. Show one appropriate next action on desktop and 390 CSS px. Run `scripts/verify-dashboard-audit.mjs` and existing provider-fallback tests.
- [ ] Performance: compare 23 plans, 100 orders and 100 test events against prior ranking and status-read baselines. Use shared latency limits; no model request to evaluate policy. Verify deduplicated review events on repeat and restart. Owner reviews the recommended-action and proposal flow.

## 11. Release and observed business evidence

Before launching, run all affected fixture tests, typecheck under Node 22, the 256-trace report payment invariant, screenshot verification in Chrome and WebKit, and the applicable source-specific checks. Maintain the knowledge graph and backup compatibility. The proof from these tests is software behavior, not a real business result.

First live trial requires approved business identity, a working receiving bank route or approved merchant, one shared business tool connection, and an independently authorized buyer. Record actual buyer feedback, payment and cost receipts. Only after the owner verifies that result can Chief recommend the next funded trial. A card link test, owner self-payment, fixture payment, free trial, published webpage, signup, quote, or model-generated forecast is not commercial validation.

After the first three buyers, review acquisition channel, acceptance and actual contribution. After ten independent buyers, review whether the same offer draws demand repeatedly without disproportionate owner time. If recent repeat-service cohorts retain customers at a profitable price, consider expanding the existing product and metered-service pilots. Public hosting, paid ads, marketplace integrations, additional workers and recurring billing require separate evidence and authorization. The owner should be able to run this business with one shared connection for initial research and conversations; no new service account is mandatory merely to plan the business.

The largest unresolved risk is distribution and buyer willingness to pay. No amount of deterministic QA, low inference cost or payment automation can prove those without real customers. The plan improves the ability to learn, protect capital, fulfill paid work, and reinvest in validated demand.
