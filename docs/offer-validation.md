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
or margin exposure without validated quantities and costs. The next step is
to ask a willing purchasing buyer for those inputs, a deadline and price
acceptance. No live send, payment or publication is performed by validation.

The issue #368 research proposal and its Owner-gated terms are recorded in
[the proposed B1 offer pilot](offer-validation-pilot.md). Its status is
proposed and not started; it creates no customer contact or commercial authority.
