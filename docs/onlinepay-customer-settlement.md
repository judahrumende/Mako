# Customer OnlinePay settlement

An accepted AUD service proposal can use the OnlinePay checkout option in
Commercial operation. The seller must have a saved business identity and an
existing OnlinePay merchant connection in Billing. Configure
`ARCHIPELAGO_CUSTOMER_ONLINEPAY_MODE` as `test` or `live`,
`ARCHIPELAGO_CUSTOMER_ONLINEPAY_ABN` as the saved seller ABN, and
`ARCHIPELAGO_CUSTOMER_ONLINEPAY_ENTITY` as the corresponding merchant entity
ID. Live use also requires the existing `ARCHIPELAGO_ONLINEPAY_LIVE=1` gate.
The Owner must approve the exact checkout. These settings do not establish
merchant eligibility or authorize a live transaction by themselves.

The accepted order owns the checkout reference. An uncertain creation is
recovered by looking up that reference, with no second creation request.
Provider checks verify the entity, currency, amount, transaction identity and
capture, and inspect related transactions for adjustments. The scheduler checks
due checkouts again, including previously captured ones. A capture remains held
until the Owner matches an existing bank receipt to the exact payment. Matching
does not create a bank deposit. Bank reversal or a provider dispute suspends
release and removes the associated Business revenue. Partial or mismatched
receipts cannot be matched. OnlinePay fee allocation and multi-order bank
batches require separate reconciliation and are not supported by this route.

The isolated tests use fake provider responses and disposable local databases.
They do not establish live merchant access, actual settlement or delivery.
