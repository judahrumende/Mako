# Acquisition measurements

`managerAcquisition(businessId, managerId, now)` returns a scoped UTC-day
measurement and source capacity evidence. `portfolioAcquisition(now)` returns
the portfolio union and the target for currently operating Businesses. These
are read-only observations. Neither grants authority to contact, spend or
accept a payment.

Raw counts are distinct source observations admitted during the day. Exact
replays retain their original admission time. Relevant evidence requires
supported fit for a named offer and a current qualification result of
qualified or watch. The first relevant admission earns one credit per
canonical buyer and Business over its lifetime. The portfolio credits the
earliest admission across all Businesses. A renewed intent can change current
qualification without earning another acquisition credit. Duplicates count
relevant observations without a new credit in the selected scope. Irrelevant
observations are reported separately.

Qualified and contactable counts describe the currently evaluated evidence
for the credited cohort. Contactable requires a qualified result, an allowed
contact decision and no recorded suppression. Contacted counts distinct
buyers with a confirmed sent communication effect for the same Business.
Paying counts distinct buyers with positive verified net payment from an
accepted proposal linked through the historical trial binding. A draft,
permission, invoice, test payment, unresolved payment or reversed payment
cannot establish a paying buyer. Payments without a proven buyer and Business
association remain outside these counts. Refunds and reversals can change
current paying counts. The scoped payment ledger reads retain its verification
rules. Future direct order associations should supply equivalent exact binding
evidence before inclusion.

The daily target is 10,000 per operating Business. The hourly target is the
daily target divided by 24. Source estimates use observed new credits per
completed page, remaining eligible source rows where known, time until UTC
midnight and the remaining source and fleet allowances. Unknown yield
contributes zero to the conservative projection and remains visible as
unknown. Remaining candidate rows are an upper bound on relevant inventory.
Projected shortfall is a planning estimate and cannot authorize additional
pages or spending. Paused sources and exhausted allowances have zero usable
pages. Source adapters may implement `remaining` to report their read-only
candidate inventory. Sources without that capability report unknown.

Historical handoffs without admission timestamps are migrated using the
canonical first-seen timestamp when available. These historical times have
source-time precision. New admissions use the local admission clock.
