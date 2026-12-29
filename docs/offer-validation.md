# Offer validation

The commercial scheduler records a dated decision for each active demand
experiment. Settings → Commercial operations → Offer validation shows the
buyer segment, source, trigger, contact route, fixed price, cost and capacity
uncertainties, verified private example and payment path. Decision history is
available from each experiment. Repeated reviews with unchanged evidence do
not create duplicate records.

A test decision permits a private buyer validation step. It provides no
authority to contact a buyer, commit a Team, spend money or release work.
The Chief's venture assignment limits deferred and rejected offers to research.
Existing paid obligations retain their delivery and settlement checks.

Consumers call `offerDecisionFor(experimentId)` in
`src/commerce/offer-validation.ts`. It checks the current observation,
freshness and service approval against the saved decision. An absent result
requires a new scheduler review. A test result still requires independently
confirmed costs, capacity, permissions and funding before a new commitment.
The history endpoint accepts an experiment ID and offset for paging.

The USD 2,500 supplier review remains an unvalidated hypothesis. The existing
supplier comparison identifies price changes. It cannot establish savings
or margin exposure without validated quantities and costs. A future next step
would be to seek those inputs, a deadline and price acceptance through a
permitted route after separate approval. Validation itself performs no live
send, payment or publication.

## B1 offer experiment snapshot · revision 1 · 2026-12-29

This is a private research decision. Both candidates and their prices are
hypotheses. No buyer demand, reachable channel, sale, payment, delivery window,
or contribution is established by this record.

### Evidence and selection

The dated demand profile at
[`demand-profile-report.csv`](agents/demand-profile-report.csv) was committed
2026-12-20. Its rows are explicitly `simulated_profile`; all rows report zero
provisional buyer keys and zero first-relevant matches. This is negative
synthetic evidence only, not observed buyer demand. `serviceSignals` uses
dated records from the last 30 days when a local fleet is available; this
disposable checkout has no local fleet database, so no live signal score was
available. The contract and sample tests below are technical evidence only.

| Rank | Candidate hypothesis | Dated/read-only basis | Existing test and scope | Decision |
| --- | --- | --- | --- | --- |
| Primary | One report comparing two Buyer-authorised CSV price exports from the same supplier; AUD 299 is a price hypothesis. | Supplier-specific two-export boundary is recorded in [#621](https://github.com/judahrumende/Mako/issues/621), opened 2026-12-28. That issue explicitly says its AUD 99, 149 and 299 tiers remain hypotheses pending #368 evidence; it is a specification, not demand. | `csv-comparison` in `offer-contract.ts` produces and independently checks a local AUD cents-per-item report from two fixed exports. It uses no live supplier lookup. | Prefer for a private validation proposal because the compared output has a deterministic sample and no external lookup. No live offer or channel is selected. |
| Fallback | Clean one CSV; AUD 49 is the existing catalogue quote hypothesis. | Existing service catalogue and deterministic sample, both in the 2026-12-29 candidate. No dated buyer request was found in this checkout. | `csv-cleanup` trims fields, drops empty and exact duplicate rows, and escapes formula-like cells. The shared service path enforces both 64 KiB and 1,000 data rows. | Keep as a distinct fallback hypothesis. No buyer demand or paid outcome is inferred. |

The choice is an implementation-readiness ordering, not the current demand
ranking. The active decision policy still requires a fresh supported buyer
request, original source, permitted response route, exact service approval,
verified sample, and current cost and payment evidence before a test decision.
The supplier candidate has no `serviceSignals` score because it is not an
approved service ID; the fallback has no observed records here. Missing reach
keeps both candidates out of live selection.

For the primary, the hypothesised problem is manual reconciliation of one
supplier's changing price list; the obvious free substitute is a spreadsheet
comparison. The #621 issue describes the required scope, but supplies no buyer
request or permitted route. AUD 299 is an existing audit tier; direct and
shared cost, settlement readiness, delivery capacity and actual delivery time
are unknown. For the fallback, the hypothesised problem is cleanup of one
messy CSV; the free substitute is spreadsheet cleanup. The catalogue supports
the deterministic work and AUD 49 price hypothesis, but this checkout contains
no dated buyer request or reachable permitted channel; actual cost, settlement
readiness and available capacity are also unknown. The latest-30-day service
ranking cannot resolve these gaps. These are two private hypotheses, not two
qualified offers.

This snapshot owns only hypothesis choice and the local contract boundary.
Issue #621 remains responsible for any supplier-specific Buyer order route and
its existing authorization checks. Issue #188 remains responsible for broad
template qualification. Issue #372 owns proof that an accepted order retains the
exact raw input fingerprint and stable scoped intent. The local supplier fixture
fingerprint is computed from normalized comparison output; it is not evidence of
raw-byte input identity or Buyer file authorization. Issue #529 owns seller
identity and mandate scope. This record adds no checkout, buyer authorization,
payment, or remedy source.

### Frozen validation contract

| Field | Revision 1 value |
| --- | --- |
| Seller | One named Business copy with a current owner-approved identity and verified reply address. Neither is present in this disposable checkout; no offer can be sent. |
| Buyer segment | Australian independent wholesale purchasing teams comparing price lists for one supplier. This segment is a hypothesis from the #621 scope, not a qualified buyer list. |
| Primary input | Exactly two buyer-authorised CSV exports for the same supplier and comparable period; unique `sku` and `unit_price` columns; AUD prices per each; at most 1,000 data rows per export; each file at most 256 KiB. Reject unsupported units/currency, precision, duplicate or missing identifiers, malformed or changed files, and unsupported columns before any order or payment path. |
| Primary output and checks | JSON changes report in integer AUD cents per each. The local normalizer fixture covers changed, added, removed, and unchanged-row omission. A later supplier order must independently verify those results against the exact accepted file fingerprints; this fixture does not prove the full Buyer order acceptance gate. Never describe price changes as savings or margin. The composed sample is labelled demonstration data. |
| Exclusions | Workbooks, live supplier lookups, price negotiation, tax/accounting advice, savings or profit claims, and extra suppliers or exports. |
| Price and tax | AUD 299 hypothesis only. GST/tax inclusion and seller registration are unknown; do not represent the amount as tax-inclusive or tax-exclusive until verified. |
| Delivery and retention | The composed comparison template currently says one report within one business day; this is not measured delivery evidence and must not be advertised as guaranteed. Retain only under the existing order evidence policy; retention duration is unverified and blocks purchase until resolved. |
| Remedy | A correction must stay within the accepted report scope and existing order authority. No refund, credit, or contact authority is added here. Keep purchase disabled unless the full remedy route is confirmed under existing authority. |
| Cost, capacity, exposure | Delivery cost and available slots are unknown. No provider, purchase, or outreach exposure is authorized by this record; implementation exposure cap is AUD 0. The AUD 10 processing ceiling in #621 is a limit, not evidence of total cost or profit. |
| Rejection rule | Hold if seller identity, permitted reach, tax, retention, costs, capacity, or remedy is unresolved. Reject the price hypothesis after 10 distinct eligible exposures with zero exact-scope acceptances. Count each organisation once and keep no-reply, rejection, pending quote, and paid outcome separate. |

The CSV cleanup fallback remains distinct: one CSV, unique headers, at least
one data row, at most 1,000 data rows and 64 KiB; no price comparison. Its
AUD 49 catalogue quote and 20-minute effort value are estimates, not observed
cost or buyer acceptance. The existing service proposal path creates and pins
a fresh revision when price or turnaround changes
(`src/__tests__/service-proposals.test.ts`). Supplier scope-revision behavior
and binding an accepted two-export order to that exact revision remain owned
by #621. This snapshot does not prove that changing supplier scope produces a
fresh revision. A price or scope change must create a new offer revision before
any future validation; reusing revision 1 for changed terms is a rejection.

### Proposed pilot and next fact

If separately authorized, the proposed 14-day pilot would seek 3–5 willing
qualitative conversations, no more than 10 distinct eligible exposures, and a
comparable 48-hour outcome window. Do not contact anyone or collect files from
this snapshot. Record unavailable reach as unavailable, not as no reply. The
single next fact is whether a permitted route reaches an in-segment buyer who
can authorize two comparable exports and considers the exact report worth the
stated hypothesis price. The cheapest proposed check is an owner-approved
qualitative conversation without collecting exports or sending a quote.

The local paths are covered by
`src/__tests__/business-generator-composition.test.ts`,
`src/__tests__/service-catalog.test.ts`, and
`src/__tests__/supplier-export.test.ts`. They verify the fixed demonstration
bytes and local contract limits, malformed and oversized service input, unsupported
service IDs, bounded two-export normalization, duplicate and unsupported
columns, and deterministic changed/added/removed output. The row-boundary
regression verifies 1,000 cleanup rows pass and 1,001 fail. These tests do not
verify buyer identity or file authorization, an accepted supplier-order
revision, live reach, actual capacity, retention, remedy, or settlement; those
remain explicit gates. Raw file fingerprint and accepted intent proof belong
to #372; supplier Buyer order and authorization belong to #621; identity and
mandate scope belong to #529. The exact private source paths for this candidate
are `docs/offer-validation.md`, `src/commerce/offer-contract.ts`,
`src/commerce/service-catalog.ts`, `src/__tests__/service-catalog.test.ts`,
and `src/__tests__/supplier-export.test.ts`.
