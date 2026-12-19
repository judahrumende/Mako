# Private buyer portal

The existing invoice link `/download#<token>` opens the private order page.
`/order#<token>` opens the same page. The capability stays in the URL
fragment and is submitted in a JSON body to the dedicated buyer listener.
The listener accepts mutations only from its configured HTTPS origin.
Capabilities expire 90 days after invoice issuance. Treat the link as a
secret and share it only with the agreed buyer. Access is denied after expiry.

The page shows payment, processing, availability, correction, delivery
acceptance and support status. It omits buyer input, internal evidence,
financial accounts and other orders. Downloads recheck the active settlement,
service permissions and output integrity. Repeated downloads retain the
first transmission timestamp. A finished HTTP response does not establish
buyer acceptance.

A buyer can submit a defect with an idempotency key. Local Owner access to
`GET /api/commercial-operation/buyer-corrections` lists requests.
`POST` to the same route accepts `reference`, `business` (the exact
Business trial ID), `id`, `approved`, `input` and `evidence`. Approval
attests that the input is authorised and the correction remains within the
agreed scope. The server verifies the generated output and rechecks rights
and settlement before releasing the immutable version. Repeating an identical
approval does not release another version. The original remains preserved.
Downloads serve the latest released version. Buyer acceptance is recorded
separately for that version. Financial acceptance and actual delivery costs
still require the existing Owner reconciliation process.

The portal does not send notifications, issue refunds, renew expired links
or verify external identity beyond possession of the capability. The buyer
listener must be behind the separately configured HTTPS endpoint. No live
provider or publication is enabled by this feature.
