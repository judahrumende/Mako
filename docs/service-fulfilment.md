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
After an active settlement check, each single-deliverable order has one stable
local service-generation Job ID. Its durable claim attempts record the accepted
contract and source-input hashes, the observed input hash, service-decision and
commercial-mandate revisions, result state and artifact checksum. An expired
claim can be retried under the same Job ID with the next attempt number; a stale
claim cannot publish over the current attempt. A verified artifact is releasable
only when its stored checksum and accepted contract match a verified attempt.
The local generator does not dispatch an agent or reserve provider spend.
The Job binds the exact accepted quote, reply, Business, service, scope and
input identity. When accepted terms contain an explicit delivery date or
turnaround, those terms remain covered by the contract hash; legacy quotes
without a delivery promise do not acquire an inferred deadline.

The Owner's Services and orders view shows this Job and its recent attempts.
The authenticated Buyer order status shows the accepted contract/input hashes
and verified artifact checksum for the current delivered version. A Buyer
correction reuses the same order Job and records its own version, input hash,
Owner approval path and result checksum. It does not change the original quote,
invoice, settlement or accepted service scope.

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
