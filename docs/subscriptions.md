# Customer subscriptions

The Commercial operations section of Settings offers monthly subscriptions for
approved Business services. The Owner selects the Business, reviews its fixed
scope and price, supplies the buyer's authorised input and approves the offer.
The private link is shown once. Share it only with the intended buyer.
Optional independent-buyer evidence is an Owner assertion used by the
portfolio's independent-receipt checks. Without it the receipt remains under
review for financial targets.

The buyer page shows the seller, monthly amount, scope, repeated input and
cancellation status. The buyer must explicitly authorise the schedule before
opening Stripe Checkout. The private link also lets the buyer stop future
renewals. The Owner can stop them from the subscription panel. A cancelled
subscription remains usable for an already settled current period until its
end. A pending cancellation blocks new periods and can be retried using the
same identity.

## Provider and operating requirements

Configure the customer Stripe account using
`ARCHIPELAGO_CUSTOMER_STRIPE_KEY`, `ARCHIPELAGO_CUSTOMER_STRIPE_ACCOUNT` and
`ARCHIPELAGO_CUSTOMER_STRIPE_ABN`. The ABN must match the saved seller.
Test keys remain test-only. Live keys also require
`ARCHIPELAGO_CUSTOMER_STRIPE_LIVE=1` and the existing commercial authority.
The buyer listener requires `ARCHIPELAGO_DELIVERY_ORIGIN` and
`ARCHIPELAGO_DELIVERY_PORT` with an HTTPS reverse proxy. These settings do
not publish a site or provide buyer consent.

The running commercial scheduler checks authorised subscriptions in bounded
batches, including while new commercial work is disabled. Fleet pause stops
provider access until the fleet resumes. Stripe invoices, charges and available balance transactions are
verified against the seller, buyer, subscription, fixed price and currency.
Each invoice is a separate period. Failed or held charges do not release
outputs. A refund corrects the affected period and prevents further access to
that output. Provider failures suspend access until verification succeeds.
Test payments never enter the financial ledger or release files. Subscription
receipts carry a recurring marker in the common ledger.

Billing continues at Stripe while the local server is stopped. A fleet pause
or disabled commercial operation stops local work and release, and does not
cancel an existing buyer agreement. Use the buyer or Owner cancellation
control to stop future billing. An unconfirmed provider action older than
the provider's idempotency window requires manual reconciliation. More than
100 invoices on one subscription currently requires review because the
bounded history check fails closed. Provider activation and live seller proof
remain separate from the isolated lifecycle tests.

## Verification

Run `pnpm exec vitest run src/__tests__/subscriptions.test.ts --minWorkers=1 --maxWorkers=1`
under Node 22. The tests use disposable data and a deterministic Stripe
fixture, including simulated lost acknowledgements, failed charges,
cancellation, refund, test-mode exclusion and seller mismatch. Set
`ARCHIPELAGO_SUBSCRIPTION_BROWSER=1` and the Playwright browser path to also
exercise the workspace and buyer pages in Chromium and WebKit in both themes.
