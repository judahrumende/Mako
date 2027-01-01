# B1 offer pilot proposal

**Contract version:** `mako-b1-offer-pilot-v1`

**Status:** Proposed; not started

**Evidence date:** 2027-01-01
**Authority:** Private research only. This document creates no buyer contact, exposure, quote, invoice, spend, order, or commercial operation.

This is a frozen proposal for comparing two narrow hypotheses under issue #368. It uses the current service catalogue revision `ef6a649cc73c8a3207715aa9c48c6c2fda5e43ee42b91918ec898d28c3242373` for CSV cleanup and the `standard` audit version in `src/sales-store.ts`. A change to scope, input, sample, price, tax, remedy, identity, capacity, or stop rule requires a successor version. It must not rewrite terms already accepted by a buyer.

## Candidate comparison

| Field | CSV cleanup | Supplier price audit |
| --- | --- | --- |
| Proposed role | Primary for the next private validation step | Fallback hypothesis; defer if evidence remains absent |
| Buyer segment | Australian small purchasing or operations teams that already use CSV exports | Australian purchasing teams that compare supplier catalogues |
| Buyer problem | Duplicate, empty, edge-spaced, or formula-like CSV rows need a bounded cleanup | A buyer needs to identify changed, added, and missing prices between two supplier exports |
| Recency and source | No current real buyer request or permitted response route is verified. Existing fixture evidence uses `example.invalid` and is not market proof. | No current real request, same-supplier file pair, permitted route, or validated quantity/cost evidence is verified. |
| Substitute | Manual spreadsheet filters or formulas; frequency and effort are unverified | Manual side-by-side comparison; quantities, unit consistency, and financial impact are unverified |
| Fixed offer hypothesis | AUD 49.00, from the current catalogue | AUD 299.00, `standard` version |
| Scope | One CSV: trim field edges, remove empty and exact duplicate rows, and escape formula-like cells | One supplier; two buyer-approved CSV exports with identical SKU identifiers, USD currency, and unit sizes; at most 1,000 rows per export; report changed, added, and missing prices |
| Delivery estimate | 20 minutes in the service catalogue; not a measured completion time | No verified delivery slot or labour estimate |
| Cash and labour cost | Unknown; no cost evidence is recorded | Unknown; no cost floor or validated gross margin is recorded |
| Settlement | Existing service invoice and matching bank settlement gates apply; readiness is unverified | Existing invoice and matching settlement gates apply; readiness is unverified |
| Private sample | Built-in CSV example is deterministically cleaned and verified locally | Built-in supplier comparison demonstrates changed and missing prices only; it does not prove savings or margin exposure |
| Current selection | Proposed first private follow-up on deterministic scope and sample. No live selection is proven because reach, permission, costs, and capacity are unverified. | Retain as a fallback hypothesis. Defer a live test until a real request, permitted route, comparable inputs, costs, and capacity are verified. |

The existing comparison ranks current, fresh decisions first, then the existing service score, decision, observation time, and experiment ID. Fixture observations do not count as dated market evidence, and a missing service score is not evidence of demand. A `test` decision permits only the private validation step; it cannot authorize contact, a quote, spending, delivery, or a sale.

## Frozen CSV cleanup proposal

- **Version binding:** CSV cleanup catalogue revision `ef6a649cc73c8a3207715aa9c48c6c2fda5e43ee42b91918ec898d28c3242373`; price AUD 49.00; catalogue delivery estimate 20 minutes.
- **Buyer segment:** Australian small purchasing or operations teams with one CSV they are permitted to provide for cleanup.
- **Input:** Non-empty UTF-8 CSV text, at most 65,536 bytes. The current validator requires unique non-empty headers, consistent column counts, and at least one non-empty data row. It has no separate row-count limit. The generator removes empty and exact duplicate rows, trims field edges, and escapes formula-like cells.
- **Output and check:** One `cleaned.csv` file, verified against a deterministic re-run of the accepted input. The service has no separately configured output-byte cap. The built-in example is synthetic and contains no buyer data.
- **Exclusions:** No enrichment, web lookup, row repair beyond the stated transform, meaning-based deduplication, formula execution, external transfer, or claim that the result is error-free for a buyer's downstream use.
- **Tax:** AUD price is the current hypothesis. GST and invoice tax treatment must be derived from the Owner-confirmed seller identity and tax status before any quote or invoice; that status is not established by this proposal.
- **Seller identity:** Owner must confirm the trading identity, ABN, customer-facing contact, and applicable tax registration before any public or buyer-facing offer. No seller identity is asserted here.
- **Remedy:** No customer remedy is approved or frozen in the product for this proposal. The Owner must approve a correction/refund rule before any offer can be sent. Until then, the rejection rule below prevents a customer commitment.
- **Capacity and cost:** 20 minutes is a catalogue estimate only. Actual slot availability, labour cost, acquisition cost, payment fee, and net contribution are unknown. No worker or delivery slot is reserved.
- **Price and exposure cap:** Proposed price is fixed at AUD 49.00 for this version. Private research authorizes AUD 0 spend. At most 10 eligible exposures across the whole pilot, subject to separate Owner approval and recipient permission.
- **Rejection rule:** Reject the live test if identity or tax treatment is unresolved, exact terms or remedy lack approval, recipient permission is absent, accepted input is invalid or oversized, settlement cannot be verified, capacity or cost makes the offer unjustified, or the current evidence no longer supports the offer. Do not silently substitute different terms.

## Frozen supplier audit fallback

- **Version binding:** `standard` audit; AUD 299.00; one supplier and two buyer-approved CSV exports with identical SKU identifiers, USD currency and unit sizes; no more than 1,000 rows in either export.
- **Buyer segment:** Australian purchasing teams that can lawfully provide two comparable exports for a named supplier.
- **Output:** A private comparison that labels changed, added, and missing prices. It does not infer quantities, savings, margin, or purchasing decisions.
- **Input and sample:** Both exports must be explicitly approved for this use and match the stated identifiers, currency, units, and row limit. The existing built-in sample is synthetic. A real comparison requires two matching, buyer-approved files.
- **Tax, identity, cost, remedy, settlement, and capacity:** Unresolved Owner gates with the same no-commitment effect as the CSV cleanup proposal. Delivery cost and slot estimate are unverified. The AUD 299.00 amount is a hypothesis, not validated willingness to pay.
- **Rejection rule:** Defer if either file is missing or unauthorized, units or currency differ, the buyer asks for savings/margin claims unsupported by quantities and costs, the exact route or permission is absent, or any Owner gate is unresolved.

## Proposed 14-day measurement window

The clock starts only after the Owner separately approves a complete successor activation record with identity, tax, exact customer terms and remedy, a permitted route, available capacity, and a settlement path. This version itself does not start the clock.

- **Duration:** 14 consecutive calendar days from explicit activation. Stop earlier at the cap or when a safety, permission, fulfilment, or settlement blocker appears.
- **Eligible exposure:** One distinct buyer organisation that either initiated a relevant request or explicitly agreed to receive this exact version through a permitted route. Deduplicate by verified organisation. A search result, directory record, page view, inferred interest, or fixture is not an exposure. Maximum 10 total. No person may be added or contacted by this proposal.
- **Willing conversation:** One distinct eligible organisation whose authorised representative explicitly agrees to a qualitative conversation about the stated problem. Count each organisation once. Target 3–5 only when those conversations occur with permission; do not manufacture a denominator by outreach.
- **Comparable window:** For each exact offer delivered through an Owner-approved permitted route, start one 48-hour observation period at the recorded delivery time. Compare only matching segments and the same frozen version. If exact delivery time or permission is missing, classify reach as unavailable and do not start its window.
- **Outcome classes:** `unavailable reach`, `no reply by 48 hours`, `rejected`, `pending quote`, `accepted but unpaid`, `paid with matching cleared settlement`, `delivered`, `accepted delivery`, and `refunded/reversed` remain separate. Silence is not acceptance. Count revenue only after verified settlement; count an accepted sale only after its existing payment, delivery, and acceptance gates pass.
- **Time and spend caps:** Research uses built-in samples only and authorizes AUD 0. If an Owner activates a later pilot, the total remains at most 10 distinct eligible exposures and 3–5 willing conversations. Any paid tool or acquisition cost needs its own explicit approved allowance. This version reserves no funds and no work capacity.

## Next fact and current Owner gates

The cheapest completed check is the local built-in CSV example in a fresh fleet with no bank, budget, order, or communication effect. It returns a current private `test` decision and keeps `commitmentAuthorized` false.

The next fact that would change the evidence is a real buyer's explicit, recorded willingness to discuss the exact AUD 49.00 scope through a permitted route. No such permission or conversation is recorded here. Before any external pilot, the Owner must resolve seller identity and tax status, approve final price and remedy language, verify recipient permission and the route, confirm capacity and actual cost evidence, and retain the existing exact payment settlement and delivery acceptance gates.
