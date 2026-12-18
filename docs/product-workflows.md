# Product workflows

The Chief can use `business_products` to list the 57 research plans, preview or save a branded copy, read its plan and counts, inspect a sample, check readiness, discover actual enquiries and draft a quote. List returns a cursor in `next`. Read accepts the copy ID and an optional section in `voice` such as `plans` or `launch`. Draft requires the enquiry ID and an explicit UTC payment due date. Each copy has an immutable plan and a distinct brand. The 50 downloadable offers have scoped generators and proposed fixed prices. The remaining plans are private research.

## Owner and buyer

Confirm the operating mandate with customer replies enabled and configure seller identity and bank details in Finance. Set `ARCHIPELAGO_PRODUCT_PORT` to an unused local port and `ARCHIPELAGO_PRODUCT_ORIGIN` to the exact public HTTPS origin. The listener binds only to loopback. An operator must independently configure and verify an HTTPS reverse proxy to that port. Never proxy the owner dashboard. No external hosting, DNS, mail, payment or account changes are made by this workflow.

Open Settings → Product workflows. Start the isolated listener, check readiness, inspect the sample and approve each copy's publication and price. The buyer visits the displayed `/services/<copy-id>` path on the configured origin, supplies authorised input and keeps the private order link. The Chief can discover the enquiry and draft terms. The owner reviews the exact quote, including the due date, and the buyer accepts it on the private page. The owner issues the invoice and matches the exact bank deposit against its reference and date. The running dashboard generates and verifies the file after settlement. The buyer downloads it from the private link. The owner records actual costs and separate buyer acceptance. A reversal stops future downloads and preserves the history.

The public origin, certificate, proxy, reachability, buyer demand and actual bank settlement require independent verification. A private link is a bearer credential. The database stores its hash, and the buyer must retain the link. Keep the listener protected with appropriate deployment-level traffic controls. No automated outreach, marketplace publishing, provider purchases, refunds or bank transfers are performed.

## Recovery and privacy

The local `product-workflows.db` contains buyer names, email, authorised input, quote and invoice records, generated files and token hashes. It is included in fleet backups and host transfer. Protect backups as private business records. The bank ledger remains in Finance. A lost buyer link cannot be recovered from its hash. Review the original enquiry before arranging a replacement. A changed catalogue term requires a new copy and approval. The existing mandate, pause and exact-payment checks apply to generation and release. Local tests use disposable stores and do not establish live reachability or demand.
