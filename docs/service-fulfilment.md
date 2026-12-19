# Service fulfilment

An issued order retains the accepted proposal revision, buyer, input fingerprint,
scope and invoice. Legacy orders retain their original AUD quote line. The
commercial scheduler claims one due Stripe check per tick before contacting the
provider; failed or interrupted checks can be retried after 60 seconds. A
claim does not establish settlement. Bank orders still require the exact active
AUD bank receipt. Stripe orders require fresh live matching settlement from
`activeCustomerSettlement`; test, held, disputed, refunded and stale evidence
cannot release work.

`fulfilServiceOrders` checks current service permission, the approved input,
capacity and the pinned edition before generating and verifying the output.
Retrieval and transport completion recheck the same evidence and settlement.
The first completed transmission is retained; an interrupted transfer or retry
does not create a second delivery. A transmission does not prove buyer
acceptance. A verified edition or output failure quarantines the service and
marks the affected order for review, retaining the original obligation. A
quarantine requires investigation and a reviewed repair before further work.
The local Owner service endpoint accepts `resume-service` with the original
reference, approval and repair evidence. It rechecks settlement, input, capacity,
permission and the original edition before clearing the review. A corrupted
existing output needs separate investigation; the action cannot replace it.

`serviceOrders` exposes payment, production, delivery, Delivery acceptance and
sale states separately. Stripe delivery acceptance is stored separately from
the bank growth ledger. A later reversal suspends retrieval and removes active
sale status while retaining the acceptance history. A provider payment is not
a bank receipt or an Owner payout.

For #280, corrections must retain the original version, verify the replacement
and recheck permission and settlement before release. Repeated retrieval must
reuse the same delivery identity. For #279, follow-up must use verified delivery
and current permission; unresolved reviews and reversals remain obligations.
Keep cohort and payment identity linked to the original Business, and do not
count a repeat offer or delivery as a receipt.
