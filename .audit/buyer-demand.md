# Australian buyer demand and the first A$10 million

[Wayfinder #51](https://github.com/judahrumende/Mako/issues/51) · 13 December 2026 · Desk research only

**Do not plan month one around A$10m.** One Australian buyer reports paying for two substantial procurement decisions. Neither purchase establishes access to that buyer, repeat volume or a price Archipelago can command. The A$299 comparison is the cheapest first test because its inputs and output are already defined. If the goal is a larger engagement, test hardware quote comparison through an established procurement adviser before attempting supplier financial assessment. The latter requires a credible financial reviewer.

## What buyers actually bought

All figures below are AUD unless marked otherwise. South Australia's Department of the Premier and Cabinet (DPC) labels the [2024–25 consultancy table](https://www.dpc.sa.gov.au/resources-and-publications/annual-reports/2024-25-annual-report/financial-performance/consultants-disclosure) **actual payments** for work undertaken that year. These are neither tender ceilings nor necessarily the full fees, single invoices or one month's work. GST treatment is unspecified there.

| Decision and potential buyer | Evidence | Narrow offer to test |
| --- | --- | --- |
| Which supplier prices changed before our next order? Australian importer or wholesaler buying in USD | [Standard offer](../src/sales.ts#L40-L54): A$299 asking price. No matched Australian purchase found in the sources reviewed. [MarketMan](https://www.marketman.com/pricing) lists price tracking and alerts alongside monthly plans including $249. That is bundled software, currency not assumed here, and a competing option, not a transaction. | Compare two approved CSVs for one supplier, at most 1,000 rows each, matching SKU identifiers, USD and unchanged units. Flag changed, added and missing prices. A price difference alone does not establish savings. |
| Can shortlisted suppliers support a critical contract? Procurement lead selecting an operator | DPC paid **$20,000** to Bentleys SA Audit Partnership for financial analysis of shortlisted Innovation Hub operator candidates. | Prepare a source-linked comparison of buyer-authorised statements, discrepancies and missing evidence for a qualified reviewer's decision. No solvency assurance. A preparation-only subcontract could earn much less. |
| Which hardware proposal offers better commercial terms? IT sourcing lead facing a device refresh | DPC paid **$49,100** to Elevate Management Consulting for analysis and commercial recommendations on acquiring hardware. | Normalise quotes for quantities, support, warranty, term and lifecycle costs; show assumptions and reversals in ranking. Buyer retains selection. The disclosure does not say a spreadsheet alone would have won. |

DPC also [paid ArcBlue $155,788](https://www.dpc.sa.gov.au/resources-and-publications/annual-reports/2024-25-annual-report/financial-performance/contractors-disclosure) for specialist support to its procurement team. This suggests an adviser channel worth testing, not a partner agreement or another hardware sale. [DPC's approval process](https://www.dpc.sa.gov.au/about-the-department/accountability/procurement-practices) still applies. One department is a biased sample: it combines sub-$10,000 consultancies, so absence of an identifiable $299 row says little about private demand. As a cross-check on evidence quality, [Victoria's 2024–25 disclosure](https://djsir.vic.gov.au/__data/assets/pdf_file/0007/2433409/107385269c6399385901dab51f58433f82f98828.pdf) shows a $48,000 approved report with **zero** expenditure that year (Association of Australian Medical Research Institutes). Counting approvals would overstate current spend.

## Reverse calculation, not a forecast

Assume 30 calendar days, no opening pipeline, one order per distinct buyer, full face value earned on accepted delivery, no tax deduction, discounts, refunds or partner share. This favourable proxy for gross sales is neither an accounting determination nor distributable Owner cash. Model the two historical amounts as hypothetical unit fees. For each row, orders = ceiling(10,000,000 / fee). Suppose 10% of permissioned opportunities become qualified proposals (budget, authority, usable inputs and deadline), and 20% of proposals win. Assume every win is accepted in time for this first table.

| Fee | Orders | Gross sales | Orders/day | Proposals | Opportunities | Review hours/order | Total hours | Reviewer equivalents |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 299 | 33,445 | 10,000,055 | 1,114.8 | 167,225 | 1,672,250 | 0.5 | 16,722.5 | 140 |
| 20,000 | 500 | 10,000,000 | 16.7 | 2,500 | 25,000 | 40 | 20,000 | 167 |
| 49,100 | 204 | 10,016,400 | 6.8 | 1,020 | 10,200 | 80 | 16,320 | 136 |

These are assumed skilled review and fulfilment budgets, not measured throughput. Divide hours by 20 working days × 6 productive hours and round up. One reviewer could finish 240 comparisons, three financial reviews or one hardware engagement in that time, before sales, onboarding, corrections or delays. The pooled numbers assume divisible work and a full month available. Even five minutes per proposal adds 13,936 hours rounded up for the audit. Creating 5,000 identities by day 26 supplies neither authorised opportunities nor evidence of qualified reviewer capacity.

At 1% overall conversion, double the opportunity counts. At 2% but only half of wins paid by cutoff, double them for a cash target. Even at **10%** overall, the audit needs 334,450 opportunities. For scale, [ABS counted 996,203 employing businesses on 30 June 2026](https://www.abs.gov.au/statistics/economy/business-indicators/counts-australian-businesses-including-entries-and-exits/latest-release). The base audit funnel exceeds that entire employing population before filtering by sector, USD files or permission. ABS excludes general government; this is a scale comparison, not an addressable market estimate.

### When would money arrive?

Illustrative elapsed calendar days from first opportunity, assuming valid data at award, no disputes and no extra bank delay. [Shared Services SA](https://sharedservices.sa.gov.au/myinvoice/late-payment/what-is-late-payment-interest) describes a conditional 15-calendar-day policy from invoice receipt. Use that interval only for the two public buyer scenarios. It is not measured sales time, a private-sector term or guaranteed settlement.

| Offer | Assumed sequence | Earliest cohort result under these assumptions |
| --- | --- | --- |
| Comparison | 2 days to agree + 1 to confirm bank payment + 1 to deliver and accept | Cash after 3 days, earned after 4. Starts by day 26 can finish by day 30; that requires about 1,286.3 wins per start day across 26 days. Preserve payment before delivery. |
| Financial analysis | 10 days to award + 10 to acceptance and invoice + 15 to payment | Earned after 20, cash after 35. Only starts on days 1–10 can earn in month one: 50 wins per start day. |
| Hardware advice | 15 days to award + 20 to acceptance and invoice + 15 to payment | Earned after 35, cash after 50. No new cohort finishes in month one. |

Under those assumptions neither advisory option delivers month-one cash from scratch, regardless of parallelism. An advance could change cash timing without proving delivery. Measure accepted work, invoiced value, cleared receipts net of reversals and available payout separately.

## Cheapest ways to reject the assumptions

Proposed tests only. Start with existing authorised evidence or public requirements. Any later buyer test needs a permitted channel. No buyer contact, enrolment, purchase or live transaction was performed.

1. **Comparison:** inspect headers and unit conventions before asking for files. If none of five permissioned importers with a pending price update can supply compatible USD exports, reject that segment for the current format. If compatible, show a redacted example and exact $299 terms. Zero cleared purchases from 14 independent qualified proposals would occur only 0.8¹⁴ ≈ 4.4% of the time at a 20% close rate, assuming equal independent chances and a complete decision window. Revisit price or channel before scaling.
2. **Financial analysis:** check a target brief's signatory, independence, insurance and data-access terms against available credentials. If mandatory conditions cannot be met, reject direct delivery for that brief before building anything. A reviewer willing to accept a preparation-only subcontract must specify its actual fee and responsibility; otherwise discard the $20,000 assumption.
3. **Hardware advice:** read the next relevant procurement brief for approved suppliers, dates and scope. A mandatory inaccessible panel or acceptance after day 30 rules out that opportunity for month one. Compare two public or synthetic quotes manually; if terms cannot be reconciled without confidential clarifications, require buyer access before quoting. Reject the $49,100 model if the buyer only budgets for a small comparison or requires full negotiation services.

**Next decision:** which channel can document a permissioned, time-bound decision, a fee retained after partner costs and a reviewer with measured hours? Record the first paid and accepted outcome, elapsed days, corrections and contribution before sizing Teams or promising repeat service. A single purchase tests willingness once, not repeatability.
