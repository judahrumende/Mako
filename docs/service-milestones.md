# Service payment milestones

A service draft can be revised with two to eight stages. Each stage contains a
label, a positive integer `amountCents` and authorised source `input`. The sum
must equal the quoted price in the proposal currency. Each input must produce
a valid output for the quoted service. The first input is also the order input.
The proposal includes each stage's amount, filename and output checksum in the
buyer-facing terms. The acceptance line binds the complete revision. A fixed
public edition cannot be substituted with staged work.

After acceptance, the order has one stable payment reference per stage. Use
the stage invoice to prepare an approved hosted checkout or match an exact
AUD bank deposit. The existing provider verification and bank evidence rules
apply. A payment for a later stage can be recorded early, but its file remains
locked until preceding stages have settled and been transmitted. A pending
correction also holds subsequent stages. The private order link shows stage
status and outstanding amounts. Download completion records transmission.
A buyer can request a correction through that link. An owner can record
resolution evidence after checking the original agreed output.

The customer payment ledger attributes each receipt to its stage. Refunds and
reversals reduce the corresponding receipt and suspend further dependent
downloads. The parent order is not a second receipt. The original agreement
and delivery history remain available for review.

## Limits

Stages use independently validated outputs of the same service. A correction
can confirm the original pinned output after review. A changed scope or a
generator change that alters the pinned output requires a new reviewed
agreement. A reversed bank deposit cannot be silently replaced under the
same reference. Hosted checkout availability and live settlement depend on
the configured provider and existing approvals. Tests use disposable stores
and isolated provider responses.
