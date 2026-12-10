# Archipelago cash-first growth strategy

Research date: 6 December 2026. The local implementation began on 7 December 2026. The approved operating policy and its staged implementation are described below.

## Implementation status — 7 December 2026

Open [Finance → Growth](http://127.0.0.1:4174/finance?tab=growth) to review the current commercial stage, accepted receipts, actual cost reconciliation, reinvestment headroom and the 17 method gates. Sales supports repeat audits and individually prepaid monitoring months. Chief of Staff reads the same growth evidence before recommending work. New commercial worker proposals in configured fleets must have an unassigned funded order, a current cost review and sufficient converted AUD capital, with an allocation reserved at creation and an active-payment check during execution.

The local digital kit and four-comparison monitoring pilots are implemented. They use exact confirmed bank receipts, separate customer identity, pinned original synthetic content, and owner-approved artifact release. They are not a public storefront, hosted API, or automatic recurring billing service. Those integrations require independently validated demand and their own approvals. The first repeat-service offer is one comparison per AUD 249 month; four comparisons apply to the later metered pilot.

Verification: Node 22 typecheck and 20 targeted tests passed, including the repeat-sales browser fixture, actual ledger reconciliation, worker allocation/reversal, two pilot types, proposal policy, 256 report payment traces, and model-provider fallback. The dashboard audit passed. The extended browser fixture also checked Growth at desktop and 390 CSS px. Actual commercial demand, live provider billing, public deployment, and the planned 100-order before/after performance baseline remain unverified.

### Financial and operating hardening

- Completed discretionary purchases and confirmed worker expenses continue to count against the cumulative reinvestment allowance. Finance and Growth show the actual reserve shortfall.
- Growth reviews calculate the next action locally and save a completed Chief of Staff job. Saving the same reconciliation no longer consumes inference credits or creates another review. New sales conversations can still require model reasoning.
- Software expansion requires two independent customers to have paid for two of the last three completed UTC months, including the most recent completed month. Existing paid obligations take priority even if new expansion is ineligible.
- The owner must save receiving bank details before issuing a pilot invoice. Cancelled or unused expired paid pilots require review and actual refund evidence. Australian bank calendar dates at the month boundary remain valid for the matching paid monitoring period.

Node 22 typecheck, 27 targeted tests, and the dashboard audit passed after hardening. The real fixture-backed growth workflow verified the month-boundary receipt and the unchanged report payment gate.

## Decision

Start with the AUD 299 supplier price-change audit, method 9. Use related, prepaid custom implementations (7) and fixed-scope freelance work (14) as alternatives when an actual buyer exists. Offer repeat monitoring to satisfied audit buyers before building software. Turn repeated, paid work into templates, training, and digital products (5, 8, 10). Invest in an agent-accessible subscription, SaaS application, and metered API (1, 2, 3) only when repeated purchases and measured economics support them.

Keep the existing 17 method identifiers. Add a separate activation priority and evidence-based growth stage. A method's original catalog rank describes its strategic potential. Its activation priority describes when it should receive attention and capital.

Do not launch 17 businesses. Use one narrow market and one shared sales pipeline first. Chief of Staff selects the best available eligible opportunity, reuses current workers, and stops speculative spending when evidence or cash runs out.

The proposed implementation order is G1, G2, G3, G4, G5, and G6. G1 and G2 establish financial and decision authority. G3 enables repeat cash receipts. G4 connects decisions to the existing scheduler and workspace. G5 and G6 implement product and recurring software delivery only after the corresponding commercial gates pass.

```text
G1: verified financial evidence
  -> G2: stage, eligibility and budget policy
     -> G3: repeat AUD orders
        -> G4: Chief of Staff and workspace
           -> G5: paid digital products
           -> G6: repeat service and subscription software
```

G5 and G6 can branch independently from G4 if each has its own paid demand and capital allocation. A reusable product does not have to precede a prepaid recurring service. If buyers request the service first, sell the service first.

## Current evidence

The running dashboard at `127.0.0.1:4174` returned zero agents, prospects, and sales orders. Its Composio connection and dedicated mailbox were not active. No paying-customer, renewal, or acquisition-cost evidence is available from that workspace.

The current system has useful parts:

| Current component | What it proves or provides | What is missing for growth |
| --- | --- | --- |
| `src/sales.ts`, `src/dashboard/sales-service.ts` | Public organization research, recorded recipient permission, approved drafts, actual replies, and one AUD supplier audit order per lead. | Stable customer accounts and multiple accepted offers over time. The sales order ID is currently derived only from the lead ID. |
| `src/orders.ts`, `src/order-operations.ts` | Exact AUD payment, deterministic catalog report, and receipt-checked delivery. | Customer and service-period linkage, acceptance and cost evidence for other services and products. |
| `src/business-playbook-catalog.ts` | 23 plans across the 17 methods, including discovery, delivery, and scale checks. | Capital-growth eligibility is distinct from a playbook's activity stage. Several methods have only a discovery plan. |
| `src/business-playbook.ts`, `src/dashboard/business-review.ts` | Forecast validation, expected-net ranking, evidence-date checks, owner approval, and pinned procedure. | The candidate's budget and evidence reference are partly model-supplied. A high expected 90-day profit can outrank near-term cash. A server-side growth gate must use actual records. |
| `src/manual-finance.ts` | Owner starting funds, reserve, confirmed non-reversed receipts, purchases, reinvestment percentage, and estimated return threshold. | Current discretionary purchase headroom uses gross collected AUD receipts. It does not measure service contribution, obligations, taxes, or all provider costs. |
| `src/integrations/business-mcp.ts`, `business-sales.ts` | One fleet-wide session for approved business research and a dedicated email inbox, with published-rate reservations and reported charges. | Live account eligibility, cost reconciliation, and paid customer acquisition are unproved. USD tool allowances are distinct from the AUD cash ledger. |
| `src/inference/chatgpt.ts`, `src/inference/openrouter.ts` | Actual or unresolved provider usage, capped inference, monthly API renewal, and plan fallback. | Attribute paid usage to a business offer and reconcile its AUD cash exposure. A plan's allowance is not a cash balance. |
| `src/strict-revenue.ts`, `src/revenue-milestones.ts` | Revenue goals and existing expansion checks. | Goals are ambitions and status indicators. They are not proof of demand or authority to spend. Do not combine separate USD and AUD receipt stores. |

Prior work in [.audit/agent-revenue-growth-plan.md](.audit/agent-revenue-growth-plan.md) already recommends a supplier exception service, then repeat monitoring and software. Retain that narrow commercial strategy. The present plan makes it an enforceable sequence across all 17 business methods and adapts it to the AUD 20 starting scenario.

## Why this route

[Australian Government market research guidance](https://business.gov.au/marketing-and-advertising/do-market-research) recommends testing customer needs, willingness to pay, buying channels, competitors, and price. Its [product development guide](https://business.gov.au/planning/new-businesses/develop-a-new-product) recommends a basic prototype and testing with real customers before production. [Y Combinator's first-customer advice](https://www.ycombinator.com/library/Ip-how-to-get-your-first-customers) supports direct, small-scale acquisition and customer discovery.

For the initial offer, [Oracle NetSuite's vendor price-list documentation](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N2368077.html) confirms that vendor prices can be imported by CSV and can span multiple currencies. [Pricefx's distribution supplier cost management](https://knowledge.pricefx.com/technical-delivery-roles/sa-knowledge-base-home/prescriptive-solution-design/role-of-industry-catalog/supported-industries/distribution/distribution-use-case-catalog/distribution-price-setting/distribution-supplier-cost-management) demonstrates an existing market for review of supplier cost updates and their impact.

These are evidence of a real workflow and of competition. They do not prove buyers will pay Archipelago AUD 299. The current implementation gives the audit a lower completion cost and fewer dependencies than a speculative SaaS launch.

Earlier researched revenue cases in `.audit/agent-revenue-growth-plan.md` show that some subscription and credit products generated substantial receipts, and that skills-marketplace launch receipts could decline substantially in subsequent months. Those records are case observations from a selected sample, not evidence of expected Archipelago income. The plan therefore treats renewal as stronger evidence than a launch or first payment.

## Commercial stages and activation gates

Thresholds below are proposed operating decisions, not statistical estimates of conversion or guarantees of future revenue. Start with a 14-day discovery window and review earlier if its cap is reached. A date alone never unlocks the next stage.

| Stage | Active work | Entry and exit |
| --- | --- | --- |
| 0. Readiness | One Chief of Staff, one shared business inbox, approved sample, available funds, real distribution channel. | Check current provider eligibility, receiving bank details, business identity, and available funds. Approve the exact operating allowance. No purchase or invoice before its existing checks pass. |
| 1. First cash | 9, then 7 or 14 when a better funded opportunity exists; 6 only if a specific buyer requests a service within current capabilities. | Aim for ten qualified buyer conversations and at least one paid audit or funded milestone. Stop speculative work at the approved cap or after ten qualified offers without an acceptance. Change one assumption, market segment, channel, or offer, before another approved test. |
| 2. Repeat paid service | Continue method 9 with fresh paid comparisons; related implementation and support when requested. | The first satisfied buyer can purchase a bounded next period. Do not call a first monitoring purchase a renewal. Aim for at least three independent paying organizations and three accepted comparable deliveries. |
| 3. Low-cost products | 5 and 8, with 10 as an optional digital storefront. | Require at least three independently accepted deliveries of essentially the same workflow across at least two organizations, two independent paid preorders or funded design partners for the proposed asset, documented redistribution rights, and sufficient refund and operating cover. Reserve preorder obligations until fulfillment. |
| 4. Recurring software and usage | 1, 2, 3; maintain profitable services. | Require at least three unrelated paying organizations; two independent customers each complete two paid service periods for the same recurring problem; at least 65% measured contribution margin for two completed periods; a funded design partner requests the specific interface; available capital covers the next bounded development experiment. |
| 5. Expansion | 4, 12, 11, 15 and adjacent opportunities when the method-specific conditions pass. | Require observed positive contribution after acquisition costs, measured capacity, reliable delivery, and approved incremental obligations. Test one channel or integration at a time. |
| Exceptional | 13, 17 and 16. | Prizes and grants are bounded opportunities, never forecasts of operating receipts. Paper-only trading is research, never funded speculation. |

Stages are derived eligibility, not permanent achievements. Reversal, refund, missing cost evidence, stale buyer evidence, or lower margins can put a previously eligible method back into review. Existing legitimate customer obligations remain visible and continue only within their approved funds and payment gates.

### The first offer and its products

- Buyer: a purchasing or pricing manager at a small industrial parts, electrical, or packaging distributor who manually checks supplier updates. Choose one segment based on reachable, consented introductions.
- Offer: AUD 299 for one supplier, two approved matching USD CSV exports, up to 1,000 rows each, and a verified changed, added, and missing SKU report. Use only the currently supported schema. Do not accept other currency, units, or broader promises until the verifier supports them.
- Demonstrate the existing practice comparison on noncustomer sample files. Confirm whether the buyer already gets the same output from an ERP, how often changes occur, what is costly about the current process, and who can approve the order.
- Repeat service test: propose AUD 249 per month for up to four comparable reports for one buyer, after the buyer requests repeat monitoring. This price and scope are a hypothesis. Test cost, time, and willingness to pay. Invoice each period separately using an exact receipt and a current approved input pair. A missed file creates an explicit waiting state, not a fabricated report.
- Digital product test: package a synthetic CSV example, validated spreadsheet/import checklist, and tested workflow. Test AUD 39 for a self-service kit or AUD 79 for an accompanying training package only after buyers ask for self-service. These are proposed test prices.
- Subscription product: expose the verified comparison engine through a narrow versioned interface when a partner asks for it and funds a design-partner trial. Reuse the same buyer problem, test inputs, sales channel, and acceptance criteria. Start with one use case and a small paid cohort.

### Acquisition without additional required services

Use the shared Composio MCP connection, the dedicated AgentMail inbox, the existing comparison practice page for a local demo, and bank invoices. Chief of Staff can find organizations, prepare sample demonstrations and business briefs, process incoming enquiries, and draft requested offers. The owner needs a real way to introduce the offer to the market.

Use owner or existing partner introductions; open, relevant requests for a service; industry meetings; customer-requested referrals; and a public example or enquiry page only after the owner approves publication. The dedicated business inbox can receive an enquiry without the buyer installing Archipelago. A public page is a later separately scoped deployment. An optional marketplace can follow if actual buyer demand warrants it; do not demand an additional account during initial setup.

[ACMA's marketing consent guidance](https://www.acma.gov.au/avoid-sending-spam) requires consent, identification and a functional unsubscribe. [AgentMail's policy](https://docs.agentmail.to/knowledge-base/cold-outreach) prohibits cold outreach and automated unsolicited sales sequences. A search result is not permission. Do not harvest addresses, submit unsolicited sales through contact forms, or use an alternative tool to circumvent provider rules. An enquiry authorizes replying within its scope; it is not blanket consent for unrelated marketing. Keep opt-outs, complaints, and delivery errors visible.

Track the channel, dated evidence, owner time, qualified interest, requested quote, actual paid order, accepted artifact, and renewal. If research produces many organizations but no permitted conversations, stop expanding research and ask the owner to resolve distribution. More search calls cannot resolve that constraint.

## All 17 methods and their drawbacks

This table gives the proposed activation order for the starting fleet. The original method numbers remain stable in the catalog. Residual risk cannot be eliminated; the stop rules avoid spending when the risk is not justified.

| Priority | Catalog method | Drawbacks to address | Operating design and gate | Residual risk / stop condition |
| ---: | --- | --- | --- | --- |
| 1 | **9. Research, audits and intelligence** | Customer acquisition, wrong or inaccessible data, one-off purchases. | One buyer niche and one exact audited offer. Use the practice report to demonstrate capability. Confirm comparable files and payment, compute deterministic results, verify and pin the artifact. Offer repeat reports when the customer asks. | No accessible buyers, unsupported mapping, refund or repeated manual corrections. Stop research when the acquisition cap is reached; reject noncomparable files. |
| 2 | **7. Agent setup and custom implementations** | Bespoke work, integration complexity, scope creep and support. | Sell one standardized paid setup or diagnostic. State acceptance fixture, deployment boundary, delivery date, support hours, and change-order terms. Reuse only independently owned reusable components. | Too many exceptions, insecure data-sharing requirement, or unpaid scope change. Decline work that cannot be verified or funded. |
| 3 | **14. Freelance and escrowed work** | Platform fees, competition, unstable income, manual verification, and limited capacity. | Respond to specific invited or permitted work with a redacted proof artifact. Prefer fixed scope and funded milestones. Use direct bank settlement when contracting directly; if using a platform, follow its approved workflow, fee schedule, identity and automation terms. | No funded milestone, irreversible IP assignment, incompatible client data permissions, or low contribution per hour. Do not assume existing MCP grants marketplace access. |
| 4 | **6. Managed SEO and local services** | Delayed outcomes, algorithm changes, competition, expectations and renewal risk. | Offer a prepaid site-content, accessibility, or reporting audit with a dated agreed baseline. Use existing customer-approved information and honest improvement measurements. Only publish approved changes; report actual enquiries or accepted fixes. | Ranking cannot be guaranteed. Stop if evidence is not measurable, the customer doesn't renew, or a proposed tactic violates platform rules. |
| 5 | **5. Skills, templates and marketplace** | Copying, incompatible tools, poor visibility, licenses and support. | Extract only owned, sanitized reusable work. Test a pinned version against representative files and buyer tools, document install and updates, include a clear license and bounded support. Presell to existing users or partners. | Competitors can still copy lawful material. If preorders or repeat installs do not materialize, avoid a marketplace build. |
| 6 | **8. Guides, books and training** | Saturated categories, weak credibility, stale information, marketing and refunds. | Use actual tested work to create one small outcome-focused guide. Pilot one lesson, obtain permission for any real case study, offer a sample, then fund the full asset from clearly disclosed preorders. Maintain a revision log. | No unique learner outcome or insufficient paid demand. Cancel/refund according to terms and law rather than produce a large speculative course. |
| 7 | **10. Online stores** | Inventory, shipping, marketing, returns and platform overhead. | Start with digital downloads for methods 5 and 8, avoiding stock and shipping. Use the existing bank order path or an approved no-monthly-fee marketplace when useful. Price after actual fees and refund/support exposure. | Digital demand and refunds still matter. Do not buy inventory from the starting fund. Physical stock requires separate paid demand and fulfillment economics. |
| 8 | **1. Agent-ready subscription tool** | Integration effort, reliability, discovery and recurring customer need. | Turn the paid, repeated supplier workflow into a narrowly scoped versioned MCP/API tool. One funded design partner, contract test, permission isolation, documented limits and a support agreement first. | An interface alone does not create customers. Keep the simpler confirmed-service delivery if integrations do not drive paid repeat usage. |
| 9 | **2. Paid app or SaaS** | Competitive market, maintenance, fixed infrastructure, acquisition and churn. | Build only the requested recurring feature, reuse the verified engine, allow manual billing at low volume, establish activation and renewal evidence. Add automated billing or hosting only when the extra cost is covered. | Poor retention, excessive support, or low contribution. Do not buy ads or add features to compensate for missing willingness to pay. |
| 10 | **3. Usage credits or API calls** | Variable costs, unreliable output, overuse, billing disputes and redemption obligations. | Start with one buyer-prepaid batch of valid outputs. Meter successful outputs with stable identifiers, reserve worst-case costs, cap usage, price for retries and refunds, separate unredeemed credit obligations from earned revenue. | Heavy usage or refunds can erase margin. Stop new credit sales until outstanding delivery cost is funded and measured. |
| 11 | **12. Leads and referral fees** | Permission, attribution, low-quality leads, commission disputes and uncertain payout. | Use opted-in introductions and signed payer terms, qualification criteria, attribution window and refund conditions. Prefer a fixed base service fee when possible. | A found company is not a billable lead. Count commissions only after the payer accepts and settles. No harvested lead lists or cold outreach. |
| 12 | **4. Managed hosting** | Recurring infrastructure costs, uptime, maintenance, credential access and support. | Use a prepaid defined service period, isolated customer environment, resource caps, restore drill, incident policy and capped support. Reconcile actual hosting charges before renewal. | Outages and variable bills remain possible. Do not host before payment, a recovery test, and a credible margin under worst-case usage. |
| 13 | **11. Sponsorships and listings** | No audience at launch, trust, unreliable metrics, advertising disclosures and renewals. | Build a relevant opted-in audience through genuine useful content first. Sell a defined prepaid placement with independently observed reach and clear sponsor disclosure. Write make-good terms. | Without real audience evidence, there is no offer. No fabricated traffic, reviews, engagement or audience counts. |
| 14 | **15. x402 paid endpoints** | Emerging buyer ecosystem, payment integration, settlement risk and network/asset complexity. | Only add a payment rail to a verified useful API if an external buyer repeatedly requests it and the owner approves the integration. Test payment and reconciliation with local fixtures, then a small independently paid pilot. | A functioning payment rail does not create demand. Do not count self-tests or unstable asset valuations as operating cash. |
| 15 | **13. Prizes** | Uncertain award, eligibility, competition, time, data and IP restrictions. | Choose at most one eligible challenge matching existing skills. Confirm rules, permitted AI use, deadline and rights. Use a bounded local effort with no entry expense unless approved. | An award cannot be forecast as cash. Stop at the cap, record actual collected prize separately. This is a spare-capacity opportunity, not regular revenue. |
| 16 | **17. Grants, gifts and token income** | Eligibility, uncertain awards, restricted funds, reporting and volatile token value. | Screen government programs against actual eligibility and project scope. Draft evidence from real work only. Separate restricted budget, reporting duties and settled external contributions. | An application or token valuation does not fund delivery. Exclude unsolicited, speculative token income and owner transfers from customer sales. |
| 17 | **16. Trading research** | Market risk, overfitting, volatility, leverage, fees and uncertain returns. | Keep research and paper testing separate. Use historical holdouts, explicit costs, and clear limitations. Zero live-trading allocation from business capital. | No method removes market risk or guarantees returns. Do not use live trading to finance the operating business. |

### Supporting research for the method controls

| Source | Decision supported |
| --- | --- |
| [Business.gov.au cash flow guidance](https://business.gov.au/finance/cash-flow/improve-your-cash-flow) and [SBA break-even analysis](https://bec.www.sba.gov/breakevenpointcalculator) | Separate cash timing, fixed costs, variable costs, and actual contribution. |
| [Upwork fixed-price protection](https://support.upwork.com/hc/en-us/articles/211063748-How-Fixed-Price-Payment-Protection-works-for-freelancers-on-Upwork), [service fees](https://support.upwork.com/hc/en-us/articles/211062538-Learn-about-the-Freelancer-Service-Fee), and [automation policy](https://support.upwork.com/hc/en-us/articles/43342677368467-Use-bots-and-other-automation-properly) | A funded milestone and platform-compliant submission matter; fees can vary between 0% and 15%. Unapproved automation and spam proposals can result in suspension. |
| [Google Search spam policies](https://developers.google.com/search/docs/essentials/spam-policies) | Avoid scaled content intended to manipulate rankings. Sell useful site work rather than generated page volume. |
| [GitHub licensing guidance](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository) | Public source availability does not grant redistribution rights. Check licenses and client ownership before selling reusable assets. |
| [Gumroad pricing](https://gumroad.com/pricing) and [fee details](https://gumroad.com/help/article/66-gumroads-fees) | A no-monthly-fee digital marketplace can reduce fixed costs, but current direct fees are 10% plus USD 0.50 plus applicable processing charges; Discover is 30%. Verify settlement, taxes and local currency costs before choosing it. No marketplace connection is required initially. |
| [ACCC consumer guarantees](https://www.accc.gov.au/business/selling-products-and-services) and [advertising claims](https://www.accc.gov.au/consumers/advertising-and-promotions/false-or-misleading-claims) | Define remedies, terms and evidence. Do not use a refund policy to remove applicable consumer rights or promise unverified outcomes. |
| [ATO GST registration](https://www.ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst/registering-for-gst) and [record-keeping rules](https://ato.gov.au/businesses-and-organisations/preparing-lodging-and-paying/record-keeping-for-business/overview-of-record-keeping-rules-for-business) | Preserve sale, fee and expense evidence. The usual AUD 75,000 GST turnover threshold and registration conditions require owner review as revenue grows. Do not spend tax liabilities. |
| [OAIC small business guidance](https://www.oaic.gov.au/privacy/privacy-guidance-for-organisations-and-government-agencies/organisations/small-business) | Check applicability of Australian privacy obligations. Limit customer data, secure it, obtain applicable permissions, and never publish it inside a training example. |
| [ChartMogul retention report](https://chartmogul.com/reports/saas-retention-the-new-normal/) | Track actual paid renewals by customer cohort; industry performance is not an early-stage guarantee. |
| [Stripe usage metering](https://docs.stripe.com/billing/subscriptions/usage-based/recording-usage-api) | Use deduplication for usage and explicitly reconcile consumed versus prepaid credits. This is a design reference, not a requirement to connect Stripe. |
| [Google Cloud cost management](https://docs.cloud.google.com/billing/docs/how-to/budgets) and [spend caps](https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps) | Alerts alone are not a hard spending cap. Provision only funded workloads and account for continuing fixed charges. |
| [Business.gov.au contracts](https://business.gov.au/people/contractors/prepare-a-contract) and [referral channels](https://business.gov.au/news/5-ways-to-reach-new-customers) | Written attribution, fees and expectations reduce referral and custom-work disputes. |
| [YouTube paid placements and disclosures](https://support.google.com/youtube/answer/154235) | Platforms require disclosure of covered paid placements. Use actual audience analytics and disclose sponsorships. |
| [Coinbase x402 overview](https://docs.cdp.coinbase.com/x402/welcome) and [settlement reconciliation](https://docs.cdp.coinbase.com/x402/seller/settlement-pending) | Payments require verification and confirmed settlement, and fulfillment must be deduplicated. A rail is not demand. |
| [Kaggle terms](https://www.kaggle.com/terms/) and [competition formats](https://www.kaggle.com/docs/competitions) | Each competition has separate rules, data/compute restrictions, judging, and IP terms. No expected prize is spendable. |
| [Business.gov.au grant readiness](https://business.gov.au/grants-and-programs/check-if-youre-ready-to-apply-for-a-grant) | Check eligibility and permitted project expenses before applying, and segregate awarded restricted money. |
| [ASIC Moneysmart crypto risk](https://moneysmart.gov.au/investment-warnings/crypto-assets) and [borrowing to invest](https://moneysmart.gov.au/how-to-invest/borrowing-to-invest) | Loss and leverage risk are intrinsic. Do not finance operations with speculative gains. |

## Capital and reinvestment

For a fleet with the current recommended starting funds, retain AUD 10 of the AUD 20 as a protected cash reserve. The remaining AUD 10 is the maximum initial operating exposure across research, mailbox, model inference and other actual business expenses paid from those funds. The owner can explicitly fund separate operating allowances. Do not assume that the per-agent USD 10 calendar-month API allowance fits inside AUD 10, or that the ChatGPT Pro subscription and additional credits are free to the business.

The proposed default remains 25% reinvestment. Apply it to verified positive operating surplus after obligations rather than gross receipts. Respect the saved owner's lower or higher permitted percentage and existing minimum estimated return policy; default to the lower applicable limit when multiple policies apply. New paid tools and worker assignments need the same financial authority as existing purchases.

Keep two views:

- Free cash: reconcile actual available AUD cash, net settled external receipts, expenses, outstanding committed purchases, unfinished prepaid deliveries, refund cover, tax obligations, and the protected reserve. Exclude unwithdrawn escrow, card capture without bank settlement, owner funds from external-revenue totals, and simulated income. Do not count a payout twice.
- Realized contribution: accepted delivery receipts net of reversals, refunds, fees and pass-through tax, minus actual acquisition, delivery, inference, tool, support, and correction costs. Include owner labor at an agreed economic rate even if no cash wage was paid. Track fixed overhead separately and subtract it before calculating operating surplus.

Track USD amounts in their original currency. Use the owner's actual AUD bank charge or other dated, verified conversion for an AUD cash decision. A USD estimate or missing exchange rate does not establish AUD spendable cash. Record subscription usage separately from confirmed cash charges. A refundable preorder can fund a reserved fulfillment obligation but cannot fund unrelated growth.

Define new growth capital conservatively:

```text
positive operating surplus =
  accepted external contribution - fixed overhead - required tax/refund holds

growth allocation =
  max(0, floor(approved reinvestment % * positive operating surplus))
  - previously committed growth allocation

new growth approval limit = max(0, min(
  reconciled free cash,
  existing purchase policy headroom,
  unused growth allocation,
  approved project maximum loss
))
```

Use cents and explicit currencies. Do not subtract a cost twice when a provider reservation becomes an actual cash charge or when a refund replaces its reserved allowance. Keep initial seed risk separate from earned growth allocation. Allow a bounded funded customer obligation to deliver even when broad new-growth headroom is zero, if the matching receipt and its own reserved costs still suffice. Preserve the existing strict USD expansion gate and payment gate. Do not silently change either when adding the AUD growth model.

### Illustrative calculations

Computed with a small local arithmetic probe. All values are invented planning inputs in AUD, not measured expenses or expected sales. In each case starting funds are 20, protected reserve 10, and reinvestment is 25%. Acquisition and delivery are cash expenses; labor is an economic cost; holds are illustrative unpaid obligations, not tax advice. No growth capital has yet been committed.

| Case | Accepted receipts | Acquisition / delivery / labor | Holds | Contribution margin | Free cash | Maximum growth allocation before other gates |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| No sale | 0 | 8 / 0 / 0 | 0 | N/A | 2 | 0 |
| One verified audit | 299 | 8 / 10 / 30 | 50 | 83.9% | 241 | 50.25 |
| Three verified audits and separately held product preorders | 897 | 12 / 30 / 90 | 150 | 85.3% | 715 | 153.75 |
| Three audits and two customers each paying two monitoring periods | 1,893 | 15 / 80 / 240 | 250 | 82.3% | 1,558 | 327 |
| Same receipts, high review cost | 1,893 | 15 / 80 / 1,250 | 250 | 28.9% | 1,558 | 74.50 |

Example: the first audit does not unlock product development. It funds the next bounded customer test within approved limits. The high-review-cost scenario fails the 65% software expansion margin despite equal receipts and cash. Preorders and paid renewals must match the specific proposed product.

Revenue milestones are goals rather than forecasts. Four AUD 299 audits would produce AUD 1,196 in gross receipts if bought and paid. That is not AUD 1,196 profit, and no evidence suggests four buyers will pay this week. The no-sale case is always valid.

## How Chief of Staff should decide

Use the following ordered rules at startup, whenever the sales or settlement state changes, and on a bounded scheduled review.

1. Review outstanding paid obligations, unresolved charges, refunds, due deliveries, and owner decisions. Fulfill only within the original scope and active payment gate.
2. Read the current finance and growth evidence. If the reserve, cost accounting, or paid-tool authorization is incomplete, pause new spending and show the missing decision.
3. Prioritize a funded, deliverable opportunity in the active market. If no funded opportunity exists, review qualified opportunities or conduct a bounded approved demand test. Do not generate activity with no decision or customer evidence.
4. Compare eligible candidates within the current commercial stage. Rank funded work before speculative work, then evaluate conservative realized evidence, cash timing, contribution per constrained hour, downside exposure, and fit with repeatable workflows. Keep anticipated future receipts as forecasts, not records.
5. Continue profitable existing services after higher stages become eligible. Reuse a current worker before proposing a new one. New workers need a real backlog that the existing capacity cannot deliver and a reserved cash exposure including their USD inference caps.
6. Propose a growth allocation only when the specific method's demand, margin, cash and capacity gates pass. Require owner approval and pin the evidence used in the decision. Recheck current evidence at approval and dispatch. No forecast can unlock a stage.
7. Stop or retry only after an explicit evidence change. Reversals, opt-outs, stale data, ambiguous charges and uncertain external actions invalidate dependent approvals. Do not automatically repeat failed demand tests without a changed hypothesis.

Record a weekly review with actual buyers, accepted work, settled receipts, refunds, contribution, hours, open liabilities, remaining operating allowance, and one next action. Require independent buyer evidence for a claimed renewal or product demand. The owner sees one recommended action and its blockers, not a confusing list of 17 parallel agents.

## Implementation checklist

Run checks under Node 22. Use a disposable `ARCHIPELAGO_HOME`, fixture providers, and the project's [verify skill](.claude/skills/verify/SKILL.md) to drive the dashboard. For each change, establish the relevant endpoint or job-decision baseline on the current checkout, then repeat it with the same fixture in its own worktree. A proposed performance acceptance gate is no more than 100 ms additional median local status/request latency across 20 warm samples with 100 opportunities and 100 orders. For data-heavy operations, compare the same workload size and report peak memory and output completeness. The current investigation has not measured this baseline.

### G1. Verified cash, contribution and demand evidence

- [ ] Depends on existing finance and order stores. Touch `src/manual-finance.ts`, `src/dashboard/workspace-reads.ts`, `src/dashboard/business-review.ts`, a focused new growth evidence module, and relevant tests.
- [ ] Derive confirmed receipts and payment status from the existing ledgers. Introduce explicit customer identity, accepted-delivery evidence, cost attribution and scoped obligations keyed by order and source transaction IDs. Do not introduce a second source of truth for money.
- [ ] Represent monetary data with integer cents, currency, actual or estimated status, dated conversion evidence, and source IDs. Provide an owner review action for unclassified provider charges and noncash review time.
- [ ] Reserve cost of committed work and purchases atomically. Reconcile actual charges once. Preserve the reserve. Add or tighten the existing purchase approval/actual-cost checks before using them for growth allocation. When a real cost exceeds an approval, show a shortfall rather than hiding it.
- [ ] Unit verification: no sale, first payment, duplicate transaction, reversed or refunded receipt, unknown provider charge, USD without a rate, owner deposit, refundable preorder, unwithdrawn escrow, and open purchase commitments. Ensure a single receipt cannot fund two expenses.
- [ ] Live fixture: enter one paid report through the real interface, record actual costs and acceptance, reload, and observe the exact expected free cash and contribution. Reverse the receipt and observe reduced growth capacity. Use fixtures for payments only.
- [ ] Performance verification: compare the real Finance summary against the baseline using 100 orders. No extra network requests on summary load.

### G2. Evidence-gated method activation and ranking

- [ ] Depends on G1. Touch `src/business-playbook.ts`, `src/business-playbook-catalog.ts`, `src/dashboard/business-review.ts`, `src/dashboard/agent-service.ts`, and tests for ranking and approval.
- [ ] Create one method policy record per original ID, including activation priority, permitted stages, evidence predicate, cash/deadline cap, permitted delivery capability and stop condition. Keep the existing discovery/delivery/scale playbook distinctions.
- [ ] Derive the fleet growth stage from the current evidence snapshot. A candidate may be technically possible but ineligible for capital. Keep explicit reason codes and record the source evidence IDs at approval.
- [ ] Use server-reconciled funding, not the candidate's self-reported available budget. An unknown subscription cash charge remains a review item, while separately approved fixed plan overhead is accounted for according to its actual terms.
- [ ] Rank eligible candidates by funded status, time to cash, downside and measured contribution. Preserve any existing business assignment and its approved lifetime ceiling. Existing legacy proposals must not bypass new growth approvals.
- [ ] Unit verification: cover all 17 IDs and every stage transition. A lucrative but unfunded SaaS forecast loses to a ready paid audit. Three paid orders from one customer do not count as three buyers. Missing renewals or low margin prevents software expansion. Reversal invalidates a stale approval fingerprint.
- [ ] Live fixture: run the real Chief proposal and owner review path with no customers, a first funded audit, and a repeat-customer cohort. Confirm the recommendation and blocker labels. Attempt a stale approval after a refund; it fails.
- [ ] Performance verification: compare ranking of 23 current plans and 100 evidence records with the baseline. No model request is needed to evaluate policy.

### G3. Repeat paid AUD service orders

- [ ] Depends on G2. Touch `src/sales.ts`, `src/dashboard/sales-service.ts`, `src/orders.ts` and `src/order-operations.ts` only where new identity or period linkage is required, the existing sales/finance UI, and order tests.
- [ ] Separate customer account, lead/contact permission, offer, order and billing period. Migrate each existing lead's one order and message links. Each accepted offer has its own durable ID, price, scope, buyer confirmation, input fingerprint and invoice.
- [ ] Add a repeat audit or prepaid monitoring offer with explicit scope, fresh customer approval and the original conversation identity. No new customer is needed for the same buyer. Add a record of customer acceptance or correction for delivered reports.
- [ ] Preserve the active-payment gate, exact amounts and deterministic output. Do not reinterpret captured card payments as settled bank cash.
- [ ] Unit verification: duplicate requests, repeat purchase from one buyer, fresh vs reused accepted files, backward compatibility, changed scope, cancellation and reversal between draft and delivery.
- [ ] Live fixture: deliver two actual verified fixture orders to the same customer through the existing sales and payment interface. Show two paid orders but one customer. Verify a reversal prevents release, and that the repeat is not a duplicate of the first order.
- [ ] Performance verification: compare Sales and invoice list loading with 100 orders. Paginate rather than load an unbounded history.

### G4. Chief of Staff operation and workspace

- [ ] Depends on G3. Touch `src/agent/local-loop.ts`, `src/local-config.ts`, `src/supervisor.ts`, `src/dashboard/public/chief-forecast.js`, `workspace-pages.js`, `workspace-sales.js`, `workspace-finance.js`, and corresponding existing routes/tests.
- [ ] Add a bounded read of the growth snapshot to Chief of Staff, including the current stage, available operating/growth capital, evidence gaps, and the best next action. Exclude private keys and unnecessary customer records from agent context.
- [ ] Queue a deduplicated review for material changes in sales, acceptance, confirmed payment, reversal, and verified costs. Reuse the existing worker and scheduler locks and owner approval route. Do not schedule unlimited expensive reviews when nothing changes.
- [ ] Present the active stage, next action, blocked methods, actual receipts, verified contribution, reserve, operating allowance and reinvestment amount in the existing workspace. Keep initial forecast clearly illustrative.
- [ ] Unit verification: repeated events queue one review; no evidence means no paid growth work; a pause is respected; missing costs and opt-outs result in visible blockers; existing agents keep their authorized budgets.
- [ ] Live fixture: start a disposable empty fleet. Configure one Chief and one shared MCP fixture. Progress an audit to paid and accepted. Confirm the dashboard recommends the next eligible action. Reload at desktop and 390 CSS px. Run `scripts/verify-dashboard-audit.mjs`, `sales-dashboard.test.ts`, `business-mcp-sales.test.ts`, and `chatgpt-plan.test.ts`.
- [ ] Performance verification: compare Home, Inbox, Sales, and Finance status reads; review events must not block navigation. Owner reviews onboarding and stage presentation before release.

### G5. Low-cost digital product pilot

- [ ] Depends on G4 and the specific product demand and rights gates. Touch the catalog, scoped product order/artifact handling, approved delivery, and related UI/test files.
- [ ] Introduce one versioned digital product with synthetic input files and a verified reusable artifact. Pin source and redistribution rights, expected output, refund terms, price, and supported workflow. Do not distribute private customer data or client-owned code.
- [ ] Reserve paid preorder obligations. Fulfill only after approved conditions and rights checks. Use existing payment evidence without treating a preorder as unrestricted operating profit. Do not build a general marketplace.
- [ ] Unit verification: two distinct preorder customers, canceled preorder, refunds, invalid license, changed artifact hash, failed installation, and duplicate delivery.
- [ ] Live fixture: publish a local preview, record two owner-approved fictional paid preorders, verify the artifact, fulfill through an authorized test channel, and reconcile refunds/costs. Customer-facing publication and live sales require approval.
- [ ] Performance verification: the verified asset can be served within the agreed size and memory limits; local status reads stay within the shared regression budget. Owner reviews checkout and delivery.

### G6. Recurring subscription and usage pilot

- [ ] Depends on G4 and the software-stage gates. G5 is optional unless the proposed subscription uses its artifact. Touch the verified engine, customer-specific read API or MCP tool, subscription/usage order and settlement handling, permission controls, and tests.
- [ ] Sell a prepaid monitoring period before adding recurring billing integration. Build one funded design-partner feature. Require actual paid renewals, enforce per-customer scope and usage quotas, and keep tenant data private.
- [ ] Meter only valid agreed outputs with durable identifiers. Idempotently settle repeated or delayed events. Respect cancellation, payment expiry, refund and restoration. Add hosted service or automated billing only after its separate approved cost and capability check.
- [ ] Unit verification: duplicate usage, wrong customer, stale files, payment expiry, blocked credits, partial delivery, retry, refund, and recovery. Run the existing report-payment invariant test.
- [ ] Live fixture: issue two payments for distinct periods for two customers, renew a contract, cancel one, and verify each accepted output and known cost. For a real pilot, require an independently authorized paying design partner.
- [ ] Performance verification: measure accepted outputs per unit cost, failure rate and review minutes over the same fixture input sizes. Reject a new interface that raises delivery exposure without covering it in signed price and limits. Owner reviews any public connection or payment integration before launch.

## Later-method decisions

G2 applies the method-specific eligibility and stop rules to all 17 methods. That does not implement all possible providers, marketplaces, hosting platforms, or payment rails. Add an actual integration only for an eligible funded opportunity whose acceptance test needs it. The one shared MCP connection remains the initial business-tool requirement. Never automatically create a new third-party account, make a purchase, publish an offer, or send a customer message without its prescribed authorization.

No live demand, realized contribution, marketplace access, provider eligibility, or paid renewals have been proved. The current zero-agent workspace and the preceding fixture-tested AUD sales workflow are the baseline. On 6 December 2026, all ten tests across `business-playbook.test.ts`, `business-playbook-dashboard.test.ts`, `manual-finance.test.ts`, `business-mcp-sales.test.ts`, and `report-order-pay-gate.test.ts` passed under Node 22. They establish the existing behavior, not the proposed growth policy. The first commercially meaningful proof will be an independently paying buyer and a verified accepted delivery. The first proof for scalable software will be repeated paid use of the same customer problem.
