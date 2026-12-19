# Marketplace reconciliation

The local control supports one reviewed Etsy digital listing and one exact
digital item per receipt. It requires a published campaign, the original
seller account, the original edition and an explicitly reviewed Business
binding. Mixed baskets, discounts, other currencies, missing evidence and
unposted payments require review. Other catalogue services are unavailable
for this channel. The control never enables publication.

## Owner controls

Run with Node 22 from the project directory. The fleet directory must be the
same one used by the local dashboard. The following command prefix applies
to each example.

    node --import tsx scripts/marketplace-reconcile.mjs

Use `status` to inspect eligibility, bindings, purchases and payouts.
Use `binding PURCHASE BUSINESS` to preview the seller and edition, then
`bind PURCHASE BUSINESS` to confirm the displayed fingerprint interactively.
Use `purchase PURCHASE RECEIPT_ID` to inspect authenticated evidence.
The `init` command creates a private `marketplace-review.json` in the fleet
directory. Fill in the purchase, receiptId, buyerId and buyerEvidence from
the actual independent buyer and receipt. `approve` rechecks the evidence
and requests interactive confirmation. Never put credentials in this file.

The running dashboard checks one approved receipt per pass, normally every
15 minutes, under the Etsy fleet lock. It reads the original seller, listing,
receipt and payment. `sync` requests an immediate check of one receipt.
Unavailable or changed evidence suspends local eligibility. An exact refund
is attributed to the original Business and suspends local delivery eligibility.
The platform controls Etsy digital delivery. This control cannot revoke an
Etsy download or initiate a refund, send, charge or listing change.

For a held payout, fill in payout, references and providerDocumentPath
in the private review file and run `hold`. For a released payout, also supply
statement, bankAt (Unix milliseconds), bankCents, otherFeesCents and
bankDocumentPath, then run `payout`. Supply the original provider and bank
statements. The Owner confirms the exact members and amount. Posted provider
fees and other payout fees are recorded separately. Matching records a local
attestation only and never creates a bank receipt or credits revenue again.
Refunds or conflicting evidence require review of the previous payout.

## Repeatable verification

    pnpm exec vitest run src/__tests__/marketplace-reconciliation.test.ts --minWorkers=1 --maxWorkers=1
    pnpm typecheck

The isolated fixture exercises the normal reviewed campaign, authenticated
read-only reconciliation, a held payment and payout, duplicate imports,
wrong editions, an aggregated bank match, refunds and provider failure.
The fixture uses disposable fleet data and an injected transport. Live Etsy
seller eligibility, payment-account statements and bank settlement require
separate Owner-controlled evidence.
