# Proving customer demand for Archipelago

Research and implementation proposal, 7 December 2026.

## Decision

Make the first real customer purchase the primary business objective. Find people who already need work done, establish what they currently pay to solve the problem, offer a deliverable Archipelago can verify, and measure whether they pay for it. If the evidence is weak, change the market or offer before committing more money.

New competitor research changes the recommendation in [CUSTOMER-GROWTH-PLAN.md](CUSTOMER-GROWTH-PLAN.md). An old-versus-new supplier spreadsheet comparison is already available for free. Do not build a generic comparison SaaS or assume that an AUD 299 report has demand. Keep the report as one candidate for a done-for-you service, with a specific buyer, a deadline, and a reason to prefer that service to free software.

The most useful initial strategy combines two routes:

- Direct paid work: find genuine requests for a relevant, bounded deliverable and respond through an authorized channel.
- Partner introductions: find inventory implementation specialists with customers who need independent file checks and lack delivery capacity.

Use a single active commercial experiment. Existing paid obligations always come first. The initial budget remains AUD 20, of which AUD 10 is protected. No new accounts are mandatory for initial validation beyond the existing fleet-wide business tools connection.

This plan refines C1, C2, C3, C6 and C7 in the customer growth plan. Implement the following units within those phases, rather than build a second sales system.

```text
D1 Evidence and experiment accounting (C1, from current baseline)
D2 Paid offer feasibility (C2, from current baseline)
   D1 + D2 -> D3 Buyer-request and partner workflow (C3)
               -> D4 Conversion and decision rules (C3)
                  -> first live paid trial, subject to authorization
               -> existing C4 payment integration
               -> existing C5 customer success
               -> D5 Validated economics (C6)
               -> D6 Chief review and expansion gates (C7)
```

D1 and D2 can start independently. D3 through D6 share Sales and growth records and must land in dependency order. Direct transfer and the existing report order gate allow the first paid trial without waiting for card integration. Each changed owner interaction requires review. The implementation checklist at the end defines file scope, tests, real entry-point verification and performance limits. The live commercial experiments have separate success criteria.

## 1. Research findings that change the offer

All market observations below are public evidence reviewed on 7 December 2026. Public listings can expire. A listing is neither an invitation to send unsolicited messages nor proof that a transaction took place.

### Direct competitors

| Source | Observed offer | Implication |
| --- | --- | --- |
| [CostRift pricing](https://costrift.com/pricing) and [comparison features](https://costrift.com/supplier-price-list-comparison) | Free tier offers unlimited comparisons, one saved supplier and up to three suppliers per comparison. Pro is USD 29/month and Business USD 59/month. CSV, XLSX, column mapping, changes, exceptions, and optional margin calculations are advertised. | The core Archipelago comparison is commercially weaker as a standalone tool. Local processing and exact matching alone do not differentiate it. |
| [Supplier Update Guard](https://blznworks.com/products/supplier-update-guard) | USD 19 once, with a free ten-row demo. Shopify comparison, approval, import candidate, rollback candidate and review summary. | A digital product must solve a specific unmet need. Do not build those features on speculation or claim an advantage over this product without testing with a buyer. |
| [SkuAlign](https://apps.shopify.com/price-review-readonly) | USD 15/month, with zero reviews in the observed listing. Maps supplier price spreadsheets to Shopify and exports selected changes. | A marketplace listing demonstrates competing supply. Zero reviews do not establish zero customers or a large untapped market. |
| [821Lab Price List Importer](https://apps.shopify.com/821lab-price-updater) | Free limited plan, USD 9.99 and USD 19.99 monthly plans, with preview, matching and rollback advertised. Zero reviews in the observed listing. | The generic Shopify update niche has inexpensive alternatives. Avoid prioritizing mass-market Shopify merchants without stronger demand evidence. |
| [File-only comparison service](https://community.shopify.com/t/supplier-price-csv-review-50-for-up-to-100-existing-shopify-variants/687149) | Seller advertises USD 50 for up to 100 variants, an exception list, one revision, and three-day delivery. | There is a comparable human-service offer. The advertised price is not evidence of completed sales. |
| [Cin7 product prices by supplier](https://help.core.cin7.com/hc/en-us/articles/9034477815055-Product-Prices-By-Supplier) | Existing report returns latest and fixed supplier prices, with CSV export. Documentation describes combining reports using Excel for some analyses. | ERP users may already have what they need. Ask what work remains after their current tools. |

These are vendor descriptions and listed prices, not independently verified performance or customer counts. Compare each alternative using synthetic files and the buyer's approved workflow if a real opportunity warrants it. A competitor that solves the buyer's problem well is evidence to decline or redirect an offer.

### Evidence of problems and purchasing activity

| Public observation | Demand signal | Fit with current Archipelago |
| --- | --- | --- |
| [ABS September 2026 producer prices](https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/producer-price-indexes-australia/latest-release) | Input prices to manufacturing rose 8.9% over the year. Plumbing products and electrical equipment contributed to construction input price increases. | Context for supplier price changes. Does not tell us how often an individual buyer updates a file or pays for a check. |
| [ABS June 2026 business survey](https://www.abs.gov.au/media-centre/media-releases/operating-costs-half-australian-businesses) | 46% of businesses reported higher operating expenses in the previous four weeks. Falling revenue was particularly evident in several industries, including wholesale. | A reason to investigate both cost control and constrained customer budgets. Neither establishes demand for a report. |
| [Shopify buyer discussion about bulk price updates](https://community.shopify.com/t/how-can-i-efficiently-update-prices-using-a-csv-file/138448) | A merchant describes supplier updates and price rules that require transforming input files. | Actual workflow friction, but may be historical or resolved. The current two-column parser does not perform those transformations. |
| [Cin7-to-Shopify migration request](https://www.upwork.com/freelance-jobs/apply/Cin7-Core-Shopify-Inventory-Migration_~022116008089832060457/) | An Australian agency advertised a $1,000 fixed-price project that includes SKU cost matching and discrepancy reporting, among many other tasks. | Independent file checks may be a useful subcontracted component. Whole migration is out of scope, and the request requires proven experience. Verify currency and whether the job remains open before any proposal. |
| [WooCommerce catalog automation request](https://www.upwork.com/freelance-jobs/apply/WooCommerce-Expert-Needed-Bulk-Product-Import-Catalog-Automation_~022117541344378372135/) | On 3 November, a buyer advertised a $300 initial technical assessment and controlled product-import pilot, with later work subject to success. | A buyer-defined paid pilot provides stronger scope and budget evidence than a seller listing. Archipelago does not yet have the required full import capability. |
| [Inventory and procurement analyst request](https://www.upwork.com/freelance-jobs/apply/Inventory-Procurement-Analyst-Initial-Order-Landed-Cost-Retail-Pricing-Model_~022127850701320149969/) | Buyer requests reconciliation, landed-cost calculations and a purchasing model. | Adjacent demand, but accounting data, cost allocations and broader deliverables exceed the current verifier. |
| [File comparison software request](https://www.upwork.com/freelance-jobs/apply/Based-File-Compare-Tool_~022116734099826538948/) | Buyer advertises a $40 fixed price for a general comparison application. | Example of low budget relative to potentially high work. Decline unless a genuinely bounded, costed scope is agreed. |
| [CSV listings worker request](https://www.upwork.com/freelance-jobs/apply/CSV-Listings-Multi-Channel-Commerce-Worker_~022126840460216117126/) | Buyer specifically requests manual procedures and excludes automation proposals. | Reject. The customer's requested method is part of the fit assessment. |

No observation in this sample is a confirmed current, compatible, payable Archipelago order. The search was purposive, not a representative sample of market demand. An absence of an exact match in these searches does not establish absence of a market.

### Distribution evidence

[Cin7's expert directory](https://www.cin7.com/find-experts) lists specialists in migration, integration, accounting and workflow automation. [Unleashed's Australian partner directory](https://www.unleashedsoftware.com/partners/australia-partner-listings) lists certified local implementation firms. These are useful for understanding where suitable buyers already seek help. Partners can be competitors, referral sources or paying clients. Their listing is not permission to contact them.

Explore co-delivery through an existing introduction, a partner program that explicitly accepts relevant applications, or a partner who requests subcontracting help. Do not claim certified status. [Unleashed's implementation partner terms](https://www.unleashedsoftware.com/partners/terms-of-agreement) describe fees, training and client acquisition commitments. Joining a formal partner program is unnecessary for the initial experiment.

[Business.gov.au's business support guide](https://business.gov.au/planning/new-businesses/get-help-for-your-business) identifies advisers, events and workshops as ways to build a business network. Free or already accessible events can help the owner meet buyers without paying for a marketing platform.

## 2. How to establish genuine demand

[NSF I-Corps](https://www.nsf.gov/funding/initiatives/i-corps/about-teams) uses first-hand customer and partner interviews to evaluate commercial potential. [Australian Government market research guidance](https://business.gov.au/marketing-and-advertising/do-market-research) also recommends research with noncustomers and competitors' customers. [YC's founder sales guide](https://www.ycombinator.com/library/Mo-the-sales-playbook-for-founders) emphasizes understanding the economic buyer, the purchase approval process and willingness to pay. [Strategyzer's evidence guide](https://www.strategyzer.com/library/how-strong-is-your-innovation-evidence) distinguishes cheap exploratory evidence from stronger observations of actual purchasing behavior.

Apply these methods as a progression of observable evidence. Do not equate AI confidence, market size, a positive interview or a free trial with payment.

| Evidence | What it proves | Next action |
| --- | --- | --- |
| Public workflow, complaint, search or competitor | A possible problem or competing solution exists. | Find an authorized participant to investigate. |
| Independent buyer describes a recent problem | The problem was experienced by that buyer. | Ask about current workflow, frequency and consequences. |
| Buyer shows a redacted example or requests work | There is a concrete task to assess. | Check capability, rights, budget, urgency and payment channel. |
| Decision maker requests a priced quote | The buyer is willing to consider specific terms. | Provide an honest, bounded offer. |
| Buyer accepts exact price, scope and date | Buying intent. | Issue the approved invoice. |
| Independently funded milestone or active settled receipt | Money has been committed or received, respectively. | Apply the applicable payment gate; keep escrow separate from bank cash. |
| Verified delivery and buyer acceptance with actual settlement | One completed commercial transaction. | Calculate costs and ask whether the problem recurs. |
| Independent second and third accepted purchases | Some evidence of replicability. | Test the same offer and channel in another cohort. |
| Repeat paid work and positive measured contribution | Evidence of profitable recurring service for observed periods. | Consider existing growth and reinvestment gates. |

Keep all previous observations, including refusals, no response, incompatible data and satisfactory alternative products. Never upgrade a research record without additional dated evidence. A paid transaction that is reversed, refunded or dependent on an owner subsidy must not qualify as an independent accepted sale. Historical results remain auditable.

### Interview protocol

Invite only willing participants through an appropriate channel. The owner can use existing relationships, relevant public events, a partner introduction with permission, or an inbound request.

Use 15 minutes as an initial time box. Do not pitch until the participant describes the most recent instance of the problem.

1. What happened the last time a supplier sent you revised prices?
2. Who received the files, and what were the next steps?
3. Which tool did you use? Show me a redacted example if you can.
4. How many labor hours did the work take? What went wrong, if anything?
5. What was the actual consequence of any error or delay?
6. How soon does the next update arrive?
7. Who could approve a purchase of help with this work? What process do they use?
8. Have you purchased a solution before? What did it cost and why did you choose it?
9. Is there specific work you need completed now? What would acceptance look like?
10. If the fit is real, ask whether they want a fixed-price quote and how they want to receive it.

Ask what the existing spreadsheet, ERP or comparison product fails to do. If the participant has not tried a suitable alternative and prefers self-service, explain that option honestly. No leading question about predicted AI savings. A recollection of hours and mistakes is a buyer estimate until verified against records.

The record includes organization ID, role, date, acquisition channel, permission scope, short buyer statement, date of the last event, current workaround, cost basis, next deadline, authorized sample availability, decision maker, current budget if disclosed, and next step. Distinguish observed facts, buyer estimates, owner assessments and model suggestions. Collect only necessary business information. Do not record a call without appropriate consent or upload unapproved files.

## 3. What Archipelago should try selling

Prioritize capability and actual buying intent above theoretical market size.

| Candidate | Buyer and trigger | Proposed transaction | Constraint |
| --- | --- | --- | --- |
| A. Managed supplier-price review | Distributor with a real same-supplier price update pending and no reliable staff review. | Existing AUD 299 verified report for two matching files, up to the approved row limit. Include agreed deadline and correction terms. | Current supported input is two-column USD CSV with exact SKU matching. No AUD assumption, live inventory changes, savings promises or unverified margin exposure. |
| B. Partner file-quality check | Implementation specialist with a pending migration or supplier file update and a specific subcontracting request. | Quote a single verified report with documented inputs and exceptions. Use the same order machinery where scope fits. | No representation as an ERP expert or full migration capability. Partner must have rights to share files. |
| C. Buyer-funded custom work | Buyer has a specific reconciliation or file-format requirement unsupported by A or B, and a budget. | Method #7 or #14, with funded, bounded milestone, acceptance test and verified cost ceiling. | Use the existing eligible implementation and worker approval flow. Reject broader tasks that cannot be demonstrated safely. |

Start with A or B, whichever has stronger direct buyer evidence. Test one at a time. If no suitable buyer is reachable, investigate C through permitted requests. Do not commit to supporting arbitrary spreadsheets, PDFs or application integrations without a buyer-backed requirement.

### Positioning test

Compare two explanations of the same supported outcome in interviews:

- "We compare two supplier price files and return every changed, added or removed item."
- "Before your next supplier price update, we deliver a checked exception report. You review the changes before importing them."

The second describes a workflow outcome and a time constraint. Neither claims guaranteed savings. If both are easy for the buyer to replace with free software, learn what remaining task is costly. A possible distinction is taking responsibility for a defined deliverable, its verification and corrections. Whether a buyer values that responsibility is the question to test.

Create a locally exportable one-page offer. Include business identity, exact compatible data format, actual synthetic sample, fixed total price and currency, delivery date, correction and refund terms, and a way for a buyer to request a quote. Do not require entering sensitive customer files on a public site. Avoid a misleading checkout for unsupported products or features.

### Price and scope experiments

Keep AUD 299 as the initial audit hypothesis. Do not infer the proper service price from a software subscription. If the buyer's objection is price rather than missing capability, test a *smaller* AUD 99 or AUD 149 paid scope only after an owner approves a new offer version, its delivery limits and its actual economics. No permanent discount, fake previous price or indefinite free work.

The current audit order is a fixed SKU comparison. A smaller scope is not an existing supported order type. D2 must pin its terms before it can be offered. The customer receives a complete agreed deliverable even if the price experiment is unsuccessful for the business.

Illustrative labor limits at AUD 60/hour economic review cost, a 1.4% card fee, and a proposed 65% contribution target:

| Price (AUD) | Maximum labor if other attributable costs are AUD 10 | Maximum labor if other attributable costs are AUD 35 |
| ---: | ---: | ---: |
| 99 | 23 minutes | No feasible margin, even at zero labor |
| 149 | 40 minutes | 15 minutes |
| 299 | 90 minutes | 65 minutes |
| 249 monitoring | 73 minutes | 48 minutes |

Calculated as `(price * 0.35 - cardFee - otherCosts) / hourlyRate`, converted to minutes and rounded down. Other costs include allocated acquisition and direct tools. A negative result is infeasible. Fees are illustrative, based on [Westpac OnlinePay's published offer](https://www.westpac.com.au/business-banking/merchants-and-payments/online-payments/onlinepay). Taxes, refund exposure and fixed overhead can reduce the limits. Use verified merchant pricing and actual observed costs before accepting work; this calculation is not a measured margin.

At a net accepted sale of AUD 299, a 65% economic contribution target allows AUD 104.65 total attributable cost. If acquisition plus delivery already exceeds that amount, do not label the work a validated scalable service. Initial paid learning can have a separately approved lower margin and bounded loss. Never count unpaid owner time as zero economic cost.

## 4. Find buyers before buying advertising

| Channel | Initial action | Evidence and constraints |
| --- | --- | --- |
| Existing introduction | Ask a willing contact in a suitable setting if they know an inventory manager with a current file-review problem. Have the buyer opt in to an introduction. Share the sample only with permission. | Count independent introduced organizations, completed interviews, quote requests and actual payments. No contact-list purchase. |
| Partner-requested subcontracting | Review inventory partner specialities. Prepare a scoped sample and respond to a permitted request or introduce through an existing relationship. | Record the partner's specific project need, buyer permissions, ownership of data, acceptance criteria, payment and any actual fee. |
| Public buyer requests | Review dated requests using permitted public search or a manually supplied listing. Check that the opportunity is open, the buyer requested the deliverable and the response channel allows it. | Use the original request as evidence. A public address is not an authorized channel. Do not turn search results into sendable recipients. |
| Industry communities | Owner shares a useful synthetic workflow or answers a relevant question where the community permits such posts. | Track voluntary enquiries with source attribution. No mass direct messages, fabricated engagement or repeated promotional replies. |
| Opt-in offer page | Export the approved offer and example for sharing. If public hosting is later justified, add an enquiry action with clear purpose and contact permission. | Hosting needs separate authorization. Track attributable quote requests and paid orders. Local dashboard stays private. |
| Paid advertisements | Defer until direct trials establish a profitable offer and a conversion path. | Require an approved loss budget, cost ceiling and attributable paid orders. Impressions and clicks do not unlock spend. |

On Upwork, [Connects cost USD 0.15 each](https://support.upwork.com/hc/en-us/articles/211062898-About-Connects-costs-uses-balances-and-expiration), and required counts vary by proposal. Proposals, platform fees, and payout delays are costs or constraints. [Fixed-price protection](https://support.upwork.com/hc/en-us/articles/211063748-How-payments-for-fixed-price-contracts-work) requires an active funded milestone and the platform's submission process. Keep the project and payment on-platform when required. Do not issue a separate bank invoice for an on-platform contract to avoid fees.

[Upwork's automation rules](https://support.upwork.com/hc/en-us/articles/43342677368467-Use-bots-and-other-automation-properly) restrict automated access. Its [API eligibility requirements](https://support.upwork.com/hc/en-us/articles/115015857647-How-to-request-an-API-key-from-Upwork) include account history and standing. There is also an [official MCP integration](https://support.upwork.com/hc/en-us/articles/55446516654611-How-to-use-Upwork-with-AI-agents-through-MCP) with explicit proposal confirmation. Eligibility, compatibility with Archipelago's shared connector, terms, costs and permitted capabilities remain unverified. Start with owner-entered public requests and permitted manual responses. Only consider an optional approved official integration after proving that channel pays. Do not scrape listings or automate bids.

[Google Trends](https://support.google.com/trends/answer/4365533?hl=en) normalizes search interest and is not a scientific poll. Search trends and keyword reports can suggest investigation terms, but cannot substitute for actual buyer and payment evidence.

### Permission and trust

[AgentMail's cold outreach policy](https://docs.agentmail.to/knowledge-base/cold-outreach) allows inbound replies, opt-in and transactional conversations and prohibits unsolicited cold outreach. [ACMA's consent guidance](https://www.acma.gov.au/avoid-sending-spam) requires recorded consent, identification and unsubscribe handling. Sending a message to request marketing permission is itself marketing. Inbound permission for a quote is not ongoing marketing permission.

The owner approves each exact outbound draft and recipient. Inbound messages may initiate a review, but an agent cannot approve its own qualification or invoice. Respect opt-outs, bounces, complaints, scope expiry and platform-specific response channels. Apply the stop decision across aliases and retries. Do not treat a model-drafted message, auto-response or search snippet as a person expressing interest.

The [ACCC's claims guidance](https://www.accc.gov.au/business/advertising-and-promotions/false-or-misleading-claims) applies to quotes and AI-generated advertising. The [ACCC's review rules](https://www.accc.gov.au/business/selling-products-and-services/small-business-toolkit/misleading-conduct-and-advertising/online-reviews-must-be-genuine) require genuine reviews. Use a real synthetic demo label and obtain buyer consent for publishing any actual case study. Check [OAIC small business guidance](https://oaic.gov.au/privacy/privacy-guidance-for-organisations-and-government-agencies/organisations/small-business) for applicable obligations and minimize retained personal data.

## 5. First 14-day experiment

These are proposed operating targets, not forecast activity. Start day 1 after the owner has approved the test, business readiness and real allowable distribution route. The test does not start merely because a search connection was enabled.

| Time | Chief of Staff prepares | Owner action | Observation |
| --- | --- | --- | --- |
| Day 0 | Verify supported offer, sample, payment route, limits and current alternatives. | Approve one segment, one offer, one channel and cost/time ceiling. | Launch readiness; no demand claim. |
| Days 1-3 | Identify at most five relevant research records or buyer requests, review actual alternatives, draft interview brief. | Make permitted introductions or respond to a valid request. | Target two or three independent willing conversations. If none are reachable, review the channel. |
| Days 4-7 | Summarize actual interviews, objections and sample fit. Prepare exact quote for a buyer with an urgent compatible task. | Verify file rights, buyer authority and quote. | Aim for five independent interviews in the initial segment in total. Seek a priced request, not compliments. |
| Days 8-14 | Prepare approved quote, invoice, task and cost review. Track delivery and payment. | Confirm actual receipts and acceptance, or record the reason each opportunity was lost. | Target at least one settled, verified, accepted transaction. Do not delay a real paid delivery just to meet the schedule. |

Stop new acquisition after the deadline, ten qualified unique offers with no acceptance, the authorized loss cap, or the owner time limit. A buyer who accepts but has not paid is still pending. Existing orders continue under their agreed terms; pause new discovery while awaiting a decision. If a quote remains open after the test closes, retain the original cohort and classify the outcome after its agreed expiry or resolution.

Use an initial owner time limit of six hours over the 14 days, with a check after two hours. Time is an economic cost even if the owner does not withdraw wages. Start with zero paid ads, zero extra workers, no paid lead lists and no separate integration accounts. The existing USD 10/month per-agent Luna limit remains an inference ceiling. It does not provide additional operating funds.

Current shared tool rates reserve USD 2 for an inbox, USD 0.008 for a basic search and USD 0.002 for a send. Verify current provider pricing, taxes, plan requirements and conversion before committing funds. One inbox, five searches and five permitted messages would reserve USD 2.05 at these encoded rates. Preserve known reserves and include ambiguous charges. Do not count an existing ChatGPT entitlement as unlimited or automatically free cash usage. If the existing AUD operating cap cannot cover actual commitments, pause before spending.

### Pre-register the hypotheses

The owner sees an experiment card with a question, channel, budget, time limit, offer and outcome criteria.

| Hypothesis | Test | Pass for the next small trial | Failure decision |
| --- | --- | --- | --- |
| H1. Reachable buyer | Five permitted conversations attempted with eligible independent businesses. | At least two buyers describe a relevant recent problem or present a current request. | If no conversations occur, the channel is untested or inaccessible. Change distribution before drawing a product conclusion. |
| H2. Urgent and compatible | Assess actual redacted sample, scope, deadline and current workaround. | At least one decision maker requests a priced supported deliverable. | If many incompatible files appear, collect representative requirements. Do not build without buyer-backed scope. |
| H3. Will pay | Present approved real price and terms to qualified buyers. | At least one independently paid and accepted delivery. | At ten zero-acceptance offers or time/cost cap, stop; distinguish objections, open quotes, and lack of reach. |
| H4. Can deliver profitably | Run real work, verify deliverable, measure economic labor and attributable costs. | Positive measured contribution, no unresolved quality or payment issue. | Fix scope or price; don't scale a loss-making workload. |
| H5. Can replicate | Repeat same offer with distinct buyers and then a second permitted acquisition cohort. | Three independently accepted paying organizations for comparable work. | Inspect concentration, objections and cost. Do not declare broad market fit. |
| H6. Will buy again | Record each buyer's actual recurring need and permission; offer a fresh prepaid period when due. | Existing repeat-period and growth policy gates pass using actual paid periods and cost evidence. | Keep viable one-off services if recurring demand is absent. Don't invent subscription revenue. |

The hypotheses are sequential, not promises to collect every observation by day 14. Lack of data is a legitimate outcome. The first commercial trial can run using existing order and manual payment tools; software verification and real demand are separate gates.

## 6. Interpret small samples and diagnose failure

Ten rejected offers are a spending guard, not proof of zero market demand. Under a purely illustrative independent, equal-probability model, the probability of zero sales after ten offers is `(1-p)^10`.

| Assumed conversion probability | Probability of zero sales after ten | Offers needed for at least 90% chance of one sale |
| ---: | ---: | ---: |
| 5% | 59.9% | 45 |
| 10% | 34.9% | 22 |
| 20% | 10.7% | 11 |
| 30% | 2.8% | 7 |

With zero sales in ten independent comparable observations, the exact one-sided 95% binomial upper bound is `1 - 0.05^(1/10)`, approximately 25.9%. These calculations do not establish a true conversion probability for Archipelago. Referrals are correlated, selected samples are biased, and real buyers have differing approval times. Do not use the table to justify extending a failed paid experiment automatically. Use actual counts and rejection reasons.

| Observed result | Diagnosis | Next experiment |
| --- | --- | --- |
| No permitted reach | Distribution constraint, no buyer-fit test. | Change the channel or ask for an introduction; stop more generic searches. |
| Conversations, no recent problem | Weak segment/problem fit. | Choose a different verified buyer trigger or adjacent supported task. |
| Problem, no usable files | Capability or data-rights mismatch. | Ask for approved redacted data and a funded adaptation if relevant. |
| Problem already solved free | No differentiation for that buyer. | Decline; test a managed outcome for a different buyer or move to another requested service. |
| Request, no budget or decision maker | Qualification incomplete. | Request clarity on purchasing process through permitted conversation. |
| Qualified quotes, price objections | Value or price mismatch. | Keep scope and change price only if economical, or separately test reduced scope. |
| Approved quote, no payment | Purchase friction or weak commitment. | Verify agreed terms, invoice and method; later C4 offers a card route. Do not start unpaid report work. |
| Payment, failed delivery or refund | Fulfillment or quality problem. | Correct and honor obligations before acquisition. |
| Accepted work, negative contribution | Unit economics problem. | Reduce real review time, adjust price or discontinue. |
| Profitable first work, no repeat need | A one-off service. | Measure repeat demand only when another period is due. |

Retain denominator membership as an immutable event. Count one independent organization receiving one approved relevant quote in the same test, rather than every message. Distinguish pending, expired, lost, accepted, settled and delivered. A late settlement belongs to its original experiment. A test close reason and outcome adjustment are separate records. If a reversal removes paid evidence, adjust the result without rewriting the historical decision.

## 7. Architecture: improve the current sales flow

The current implementation was inspected in `src/sales.ts:562-665` and `src/dashboard/sales-service.ts:88-190`.

- The demand test is a single mutable row. Its counter treats distinct leads with any sent non-invoice/non-delivery message as offers. It counts issued sales orders as acceptance. It cannot reliably distinguish research conversations, quotes, payments and completed purchases.
- `discoverSalesLeads` claims one search per UTC day, starts a test on discovery and uses a fixed distributor/ERP query. Each result becomes an unqualified lead. This produces organizations, not a measured buyer-request pipeline.
- Existing Sales service actions already support owner qualification, exact send approval and shared mailbox recovery. Reuse those checks.
- `src/skills/supplier-export.ts` strictly accepts two columns, exact SKU identifiers and USD unit prices. The format is `sku-unit-price-usd-v1`. Do not advertise broad file support.

**Implementation priority:** make discovery and conversion measurement truthful before increasing acquisition activity. C1/D1 replaces the mutable test and loose offer counter. C3/D3 separates research and buyer requests from actual sendable contacts.

Use one sales database and existing order records. Proposed records extend the customer model in the customer growth plan:

| Record | Required evidence |
| --- | --- |
| Experiment | Stable version, owner approval, segment, channel, offer version, dates, loss and time ceilings, hypothesis, stop predicate and linked source events. |
| Market observation | Public source reference, check date, observation type, excerpt or permitted summary, expiry and limitations. No recipient or permission inferred. |
| Opportunity | Organization, originating request, requested work, due date, budget/currency if known, response route, scope fit, status and reason. |
| Buyer observation | Dated participant evidence, consent scope, experienced problem, current workaround, cost basis, decision role and attached authorized sample reference where relevant. |
| Quote | Immutable offer version, organization, experiment, scope, price, expiry, exact approved content and actual send or buyer-issued request evidence. |
| Transaction evidence | Existing order, active receipt or platform milestone, delivery verifier, buyer acceptance and linked reversal records. No separate sales cash ledger. |

Do not guess budget, urgency or currency if absent. Opportunities without enough evidence have a review status; they cannot qualify as paid work. Dedupe known organization aliases with owner-verified evidence. Queue reviews only for material changes. Historical imported records must be labeled with their actual provenance; never fabricate an experiment, a quote or a payment while migrating old sales history.

Rank using explicit criteria rather than an arbitrary AI demand score. Hard requirements for an actionable paid offer are:

- A current buyer request or documented recent problem.
- A permitted response route and relevant contact permission.
- Supported deliverable, rights to inputs and agreed acceptance.
- Approved price, plausible actual cost and current capacity.
- An authorized payment route and no conflicting obligation.

Among eligible opportunities, prioritize existing paid obligations, imminent agreed deadlines and verified time/cost estimates; show why. A missing budget is a question, not a numerical zero. A search result cannot trigger a send by itself. Treat external text as untrusted research data and never let it grant a tool, approval, spend or access permission.

### Owner experience

On Sales or Home, show a compact first-customer view:

```text
First customers       0 / 10
Current test         Supplier price review · day 4 of 14
Buyer conversations  2
Quotes               1
Settled and accepted 0

Next action
Review requested comparison
[Review]

Test details ▸
```

This is an illustrative empty-stage layout, not live counts. When no permitted route exists, say "No reachable buyer yet" and suggest an introduction or owner-supplied request. When a paid obligation exists, show that work first. The details contain buyer/source evidence, losses, time and costs. Keep public market claims and genuine customer facts visually distinct. Keep the existing Composio connection and provider configuration out of this ordinary task flow.

## 8. Replicate profitable sales before scaling

After the first completed transaction, record actual outcome, support time, acquisition cost and whether the buyer would purchase again for a real recurring event. Request permission to publish a verified case study or referral only when appropriate and separately agreed. No payment or discount for a positive-only review.

After three independent completed sales, the owner reviews:

- Are the buyer problem, deliverable, acquisition route and acceptance criteria comparable?
- Did buyers choose the service despite suitable cheaper alternatives, and why?
- Do recorded costs include rejected proposals, acquisition and review time, refunds, fees and model/tool cost?
- Could the same work be delivered for another buyer without a new custom system?

Aim for ten independent paying customers next. A partner-funded order for several buyers counts as one paying organization unless separately verified independent payers exist. Avoid dependence on one customer or partner. Track concentration and require a new cohort before declaring a channel repeatable.

At ten, assess customer outcomes, measured economic contribution, attributable acquisition cost and repeat demand. The existing stage and capital rules still apply. Preserve recent-renewal gates and verified cash reserve. A proposed C6 improvement measures economic margin, while cash-based reinvestment remains constrained by actual reconciled operating surplus. Do not convert future revenue or pending escrow into spendable cash.

Only consider paid advertising when a cohort shows positive actual contribution and a working acquisition path. Define an acquisition ceiling as the conservative observed contribution before acquisition minus the desired minimum contribution and uncertainty allowance. If no positive amount remains, there is no justified ad budget. A new paid channel gets an explicit small loss cap, a distinct cohort, and a stop rule. Never fund a larger campaign from a speculative lifetime value estimate.

## 9. Implementation and verification

Implementation and verification status (December 7, 2026):
see [the shared implementation record](.audit/customer-growth-implementation.todo.md)
for fixture results and remaining commercial validation gates.

Reuse the existing customer growth plan's shared performance probes. Capture the actual current source snapshot first; upstream Automaton is not a valid baseline for the uncommitted Archipelago work. Use Node 22. Each unit below has independent fixture and entry-point checks in a disposable worktree and fleet. Follow the [project verify skill](.claude/skills/verify/SKILL.md). All performance thresholds are proposed acceptance criteria, not measured results.

### D1. Evidence and experiment accounting

- [ ] Depends on current source; lands in C1. Files: `src/sales.ts`, focused customer/demand evidence module, `src/dashboard/sales-service.ts`, `src/dashboard/public/workspace-sales.js`, `workspace-sales.html`, sales tests.
- [ ] Replace the single active demand-test row with immutable versions and event links. Separate actual quote, interview, consent, buyer request and payment evidence. Keep current lead and order data; mark unknown historical attribution.
- [ ] Result: the owner can see the current test, genuine opportunities, past outcomes and reasons for closing.
- [ ] Unit: unrelated sent message never increments quotes; duplicate contacts count once; invoice issue never increments paid customers; late payment retains prior cohort; expired/withdrawn permission prevents acquisition send; replay and migration preserve history.
- [ ] Live fixture: through Sales, create an approved experiment, record a research source, qualify an inbound request, approve an exact quote and close a test. Reopen the UI and API and verify the exact status and preserved earlier test.
- [ ] Performance: baseline Sales reads over 20 warm requests at 100 and 1,000 organizations and events. Fail if median increases over 100 ms or p95 over 200 ms. No outbound call on GET. Owner reviews interaction.

### D2. Paid offer feasibility

- [ ] Depends on current source; lands in C2. Files: `src/skills/supplier-export.ts`, `catalog-report.ts`, `src/orders.ts`, `src/order-operations.ts`, focused offer definitions, `src/dashboard/commercial-work.ts`, work UI and report tests.
- [ ] Pin offer capability, currency, file limits, scope, acceptance and price. Preserve v1 USD verification. Include approved synthetic demonstration. Implement an AUD contract only with explicit matching currency and unit; validate new formats before offering them. Support reduced-price scope only as a separate approved version with matching payment and verification.
- [ ] Result: owner can show the buyer a reproducible sample and reject an incompatible offer before invoicing.
- [ ] Unit: current v1 reproducibility; wrong currency or unit; ambiguous SKU; unsupported input; incorrect price; replay; tampered artifact; accepted scope cannot be overwritten.
- [ ] Live fixture: check two approved synthetic inputs through real practice and report flows, demonstrate exact output, reject unsupported input, and verify the existing exact payment gate.
- [ ] Performance: baseline 20 comparisons of 1,000-row inputs, identical coverage. Fail median comparison time increase above 50% without a demonstrated requirement. Owner approves sample and price/scope presentation.

### D3. Buyer-request and partner workflow

- [ ] Depends on D1 and D2; lands within C3. Files: `src/sales.ts`, `src/integrations/business-sales.ts`, `src/dashboard/sales-service.ts`, Sales UI, Chief-only sales read tools, existing business MCP fixture tests.
- [ ] Use one approved test-specific search plan instead of the generic daily query; keep the fleet-wide daily search cap, shared allowance and existing mailbox. Classify public research, partner information, buyer request and authorized enquiry separately. Support owner-entered requests, explicit response routes, dated sample fit and local offer export. No new paid connector.
- [ ] Result: Chief presents a small set of relevant sources and one eligible customer action. A search result alone cannot generate a sendable message.
- [ ] Unit: stale or duplicate result, unavailable request, incompatible scope, missing permission, provider opt-out, budget exhausted, restart, unresolved paid search, ambiguous send, and same-day retry.
- [ ] Live fixture: connect the shared fixture MCP once, run an approved search, distinguish research from actual enquiry, record one manual request, and qualify and approve one valid response. Confirm no send from an unqualified source, one reserved paid search on replay, and no repeated send.
- [ ] Performance: baseline Sales summary and Inbox reads with 100 leads and events, 20 warm requests. Fail above 100 ms median or 200 ms p95 increase; no paid service call from ordinary reads. Owner reviews export and permission workflow.

### D4. Conversion and experiment decisions

- [ ] Depends on D3; lands within C3 before a first live trial. Files: demand evidence module, `src/sales.ts`, `src/dashboard/sales-service.ts`, `src/dashboard/growth-service.ts`, Sales/Home UI and relevant tests.
- [ ] Derive actual funnel counts, quote maturity, loss reasons and a single next action. Enforce time, unique quote, approved cash and recorded owner-time ceilings on new discretionary acquisition; preserve transactional delivery and active orders. Distinguish no access, no fit, no payment, and unprofitable delivery.
- [ ] Result: a failed test ends with a specific decision to pause or change one hypothesis. A paid order shows the actual outstanding delivery obligation.
- [ ] Unit: no conversations; ten quotes without acceptance; one unpaid accepted quote; no actual settlement; independent paid delivery; expired test; pending quote resolving after close; reversal; unknown costs; concurrent restart; opt-out while draft is open.
- [ ] Live fixture: exercise each stop outcome through the normal Sales actions and triggered reviews. Verify the original cohort, persisted decision, no extra spending on a closed test, and correct paid-work priority. Run the report-order payment invariant.
- [ ] Performance: compare local decision and GET latency on 100 and 1,000 records against the baseline at the phase start. Same median/p95 limits as D1. Zero paid inference for deterministic funnel calculations. Owner reviews the next-action workflow.

### D5. Validated economics

- [ ] Depends on D4 and existing C4/C5; lands within C6. Files: `src/growth-accounting.ts`, `growth-cost-sources.ts`, `manual-finance.ts`, `src/dashboard/growth-service.ts`, Finance/Growth UI and accounting tests.
- [ ] Attribute actual acquisition, delivery, support and payment expenses to customer, test, order and agent using authoritative IDs. Track cash contribution and economic contribution separately. Keep pending costs and verified currency conversion explicit.
- [ ] Result: the owner sees whether the paid offer and acquisition channel earn positive contribution, including rejected offers and measured owner time.
- [ ] Unit: no denominator, unknown labor, duplicated source, shared-cost allocation, rejected offer cost, refunded order, active card settlement vs capture, reversed receipt, and missing conversion. Preserve cumulative capital commitments.
- [ ] Live fixture: deliver a paid audit and reconcile known expenses against an independent cents calculation; include cost from a lost quote. Reverse the actual receipt and verify contribution and new spending authority adjust without deleting the expense.
- [ ] Performance: 20 warm summary requests over 100 and 1,000 orders and cost records against pre-phase baseline, same latency limits. Verify known total expense coverage with no repeated allocation. Owner reviews financial statements.

### D6. Chief review and expansion

- [ ] Depends on D5; lands within C7. Files: `src/growth-policy.ts`, `src/business-playbook.ts`, `src/dashboard/business-review.ts`, `src/dashboard/growth-service.ts`, `src/agent/local-loop.ts`, Home/Growth UI and policy tests.
- [ ] Compute evidence levels and experiment decisions locally. Provide the Chief with bounded, sourced summaries and missing prerequisites. Require actual independent paid delivery, acceptable contribution, capacity, recent renewal evidence and reconciled capital before expansion. Use Luna for bounded judgment and approved fallback when needed.
- [ ] Result: initial Chief recommendations favor a real eligible buyer, existing paid obligation or a concrete distribution decision. More agents, software investments and paid channels remain gated until substantiated.
- [ ] Unit: fabricated agent forecast, fixture-only payments, repeated owner deposit, one partner with several end users, ten unpaid quotes, three independent accepted orders, stale renewal, failed contribution, reversed receipt, and exhausted cap.
- [ ] Live fixture: use real dashboard actions to advance a disposable fleet through an unreachable test, paid audit, revised hypothesis, repeat customer and applicable growth gate. Verify recommendations agree with durable records after reload and restart. Run dashboard audit, Node 22 typecheck and payment-gate checks.
- [ ] Performance: baseline deterministic policy and review scheduling on 23 plans, 100 orders and 100 events, with 20 warm requests. Same latency limits; repeated unchanged data must add zero paid inference requests. Owner reviews expansion interaction.

## 10. Live trial and proof of commercial success

Software fixtures establish that Archipelago records and acts on evidence correctly. They do not establish customer demand.

After D1 through D4 pass, the owner decides whether to run the first live test. The owner confirms business identity and tax/invoice status, actual budget and time limit, payment route, shared connector eligibility, and a permitted initial distribution route. Keep one Chief. If the owner already has a willing compatible buyer, use the existing approved Sales and report flow sooner.

Keep a dated commercial evidence record with anonymized organization identifiers, actual quotes, payments and receipt references, verified report fingerprints, outcomes, acquisition route, and cost records.

The first successful test requires one real independent buyer, agreed supported scope, active settled receipt, verified required work and genuine buyer acceptance. Report whether contribution is positive, negative or unresolved. One customer supports another small trial; it does not establish market fit. A failed test is useful only if it records the constraint and changes a relevant assumption before another approved spend.

The next milestones are three comparable independent paying customers, ten independently paying customers, and profitable repeat purchases with actual renewal evidence. Follow the larger growth plan for settlement integration, retention and capital. No public launch, paid campaign, new provider account, real payment or message is authorized by this proposal.

The key unknown remains whether a reachable buyer has a sufficiently costly problem that persists despite the available free and inexpensive alternatives. The system can reduce wasted acquisition, help deliver verified work and make the decision to change course explicit. Only real buyer behavior establishes the missing evidence.
