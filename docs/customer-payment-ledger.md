# Customer payment evidence

`readCustomerPaymentLedger(knownAt = Date.now())` returns payments and review
items without writing to the fleet. Amounts are integer minor units and currencies
are never converted. Group by Business, cohort and currency. Sum `netCents` for
eligible receipts. The original amount and individual corrections remain
visible. A partial refund reduces the receipt once. A dispute suspends it until
an authoritative release. A reversal removes it. Fees remain a separate field.
Unknown costs, FX, Profit and Owner payouts require their own evidence.

`customerReceiptsAt(deadline, knownAt = Date.now())` filters by the original
payment time. Pass `knownAt = deadline` for the evidence available at the
deadline. Use the current time for corrected results, including late-recorded
payments and later corrections. A date-only bank payment on the deadline's
Sydney calendar date is returned for review because the exact boundary is
unknown. Bank evidence is never inferred from a provider balance.

Stripe checkout observations are captured from authenticated account, session,
intent, charge and balance reads. Only live, matching, available funds count.
A failed verification suspends the current receipt. A bank receipt can be
explicitly matched with `matchCustomerBankEvidence` after the Owner checks the
existing exact finance record, seller and provider payment identity. Matching
never creates a bank deposit. An individual bank entry may match the gross or
the verified gross less its provider fee. Other amounts and batches require
separate reconciliation. Legacy invoices without accepted seller
and currency evidence remain in review.

## Trusted provider adapters

Use `recordVerifiedCustomerPayment(adapter, locator)` from the ledger module.
The adapter is trusted application code. Its `verify` function retrieves the
accepted order and authenticates the provider evidence independently. Do not
pass browser payloads or unverified webhook bodies as verified observations.
The result includes exact accepted terms and matching source reference, seller
ABN, currency and amount. It also includes a stable payment ID, event ID,
source-ordered integer revision, original payment time, mode, independent
customer status and cumulative captured, refunded and reversed amounts. Fees
are independent. The optional location requires an explicit authorisation
reference and a public city centroid. No street address is stored.

Each economic payment needs a unique reference, including each recurring
period or milestone. A trusted adapter must establish the provider's ordering
of cumulative snapshots. Duplicate events replay safely, older revisions cannot
replace newer ones, and conflicting identities or revisions require review.
Tests and live evidence have separate identities. A test cannot create live
receipts. The adapter must supply the true capture amount so partial payments
remain ineligible. Unsupported providers remain unverified until an adapter is
implemented and verified. There is no public endpoint for submitting arbitrary
verified observations.
