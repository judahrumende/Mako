# Customer checkout and settlement

Customer checkout is separate from Owner wallet funding. In Commercial operations,
open an accepted service order to inspect its terms and prepare the hosted
checkout or confirm an AUD bank transfer. The seller shares the private invoice
with the named buyer through the authorised communication route. The buyer
enters card details on Stripe. The return page makes no payment assertion.

## Seller configuration

Set the following in the private process environment. These values are never
written to the checkout database or exposed to the browser.

- `ARCHIPELAGO_CUSTOMER_STRIPE_KEY` is a seller-owned Stripe secret or restricted
  key with account, Checkout, PaymentIntent, charge and balance transaction access.
- `ARCHIPELAGO_CUSTOMER_STRIPE_ACCOUNT` is the expected `acct_…` account ID.
- `ARCHIPELAGO_CUSTOMER_STRIPE_ABN` is the approved seller's exact ABN.
- `ARCHIPELAGO_DELIVERY_ORIGIN` is the configured HTTPS buyer listener origin.
- Live keys additionally require `ARCHIPELAGO_CUSTOMER_STRIPE_LIVE=1`.
  An owner must approve the exact order and mode before creating checkout.

The account and ABN mapping must be verified by the owner during setup. The
application checks the account returned by Stripe against the configured ID
and the ABN against the accepted seller snapshot. Configuration indicates
availability of credentials, and the account is verified before creation and
each reconciliation. Test sessions never establish active live settlement.
The single configured account can serve Businesses belonging to that seller.
A different seller requires its own approved configuration.

USD proposals require a separately approved USD capacity assessment with
measured costs, maximum price, tax rate and tax evidence. Currency amounts are
stored as integer minor units. No exchange rate is inferred. USD bank transfer
is unavailable until a separately approved USD bank route exists. Existing AUD
bank invoices retain the Westpac confirmation workflow.

## Recovery and evidence

`startCustomerCheckout` durably binds the accepted order before making the
Stripe request. A retry uses the same idempotency key and parameters. Stripe may
prune keys after 24 hours, so uncertain creation older than 23 hours requires
manual investigation. Do not create a replacement until the original is
resolved. Only one provider can bind an order. Existing bank receipts remain
subject to the finance ledger's own duplicate and reversal checks.

`reconcileCustomerCheckout` retrieves the session, PaymentIntent, charge and
balance transaction using the seller's key. It verifies identities, amount,
currency, mode, metadata, capture, refund and dispute state. An available
Stripe balance is provider settlement evidence, and does not establish a bank
receipt or Owner payout. The browser redirect has no authority. An error
invalidates cached evidence. `activeCustomerSettlement` returns only live,
matching evidence verified within five minutes. Bank evidence remains in the
existing finance ledger.

`dueCustomerCheckouts` and `refreshDueCustomerCheckouts` provide bounded
polling for the commercial scheduler. Previously settled sessions are polled
again to discover later disputes and refunds. Consumers must recheck active
settlement before releasing work. The shared financial attribution layer must
link the provider payment ID and any subsequent bank evidence without counting
both as customer receipts.

## Provider references

The integration follows Stripe's [Checkout creation](https://docs.stripe.com/api/checkout/sessions/create),
[session retrieval](https://docs.stripe.com/api/checkout/sessions/retrieve),
[PaymentIntent retrieval](https://docs.stripe.com/api/payment_intents/retrieve),
[charge retrieval](https://docs.stripe.com/api/charges/retrieve),
[balance transaction retrieval](https://docs.stripe.com/api/balance_transactions/retrieve)
and [idempotency guidance](https://docs.stripe.com/api/idempotent_requests).
Automated verification uses isolated responses. It establishes no live seller
eligibility, payment, settlement or payout.
