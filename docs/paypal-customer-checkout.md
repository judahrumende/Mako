# Customer PayPal checkout

Configure ARCHIPELAGO_CUSTOMER_PAYPAL_CLIENT, ARCHIPELAGO_CUSTOMER_PAYPAL_SECRET,
ARCHIPELAGO_CUSTOMER_PAYPAL_MERCHANT and ARCHIPELAGO_CUSTOMER_PAYPAL_ABN for the
approved seller. Set ARCHIPELAGO_CUSTOMER_PAYPAL_MODE to test or live. Live
also requires ARCHIPELAGO_CUSTOMER_PAYPAL_LIVE=1. Configure the existing HTTPS
ARCHIPELAGO_DELIVERY_ORIGIN. Keep credentials in the server environment.

The app requires Orders v2 and Transaction Search access. The authenticated
report account number must match the configured merchant. The buyer's PayPal
email must match the accepted buyer email. The order binds the accepted
reference, revision and terms through the binding hash. A return URL carries
no payment authority. Reconciliation polls the authenticated order, capture
and balance-impacting transaction report. A completed capture alone does not
release delivery. Refunds require matching authenticated refund records.
Bank matching and delivery acceptance remain separate owner decisions.

Provider reporting may lag. Missing evidence, mismatched accounts, currencies,
buyer identities or unavailable reporting suspend release. The integration
uses stable request IDs for creation and capture. Creation beyond the retry
window requires manual investigation. No live payment was tested.

PayPal documentation
- https://developer.paypal.com/api/rest/integration/orders-api
- https://developer.paypal.com/api/transaction-search/v1/search-get
- https://developer.paypal.com/api/payments/v2/captures-refund
