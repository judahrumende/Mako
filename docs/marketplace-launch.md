# Parent’s launch checklist

For all 50 templates start with the **direct buyer site**. Amazon can print and ship the paperback after the parent submits it. Etsy can sell and release the digital book after the parent prepares and authorises an edition. No seller account, payout, live listing or sale has been verified in this checkout.

**On this Mac** double-click [Seller Setup.command](../Seller%20Setup.command). Option 1 opens this guide. Option 2 opens the book. Option 3 prepares private templates. Edit only the three templates named below in a plain text editor. Option 4 rebuilds the book. Options 5–8 connect, review, request and enable in sequence. Approve the fee in Finance between 7 and 8. Option 9 checks status and P pauses the local worker. The Terminal commands below perform the same actions. Use one method.

## Set up once

1. The parent or guardian is the seller. They should control the computer account running Archipelago, recovery email, passwords, multifactor authentication, fees and payouts. At age 13, [Etsy requires direct supervision and a parent-owned shop](https://www.etsy.com/legal/minors/). Include everyone involved as required. For [KDP identity verification](https://kdp.amazon.com/en_US/help/topic/GFN5MYGPJ4MV7PSP), the adult supplies their own details. Complete the provider's identity, bank and tax screens directly. Use the actual seller's details throughout. Confirm eligibility with Westpac and the platform before naming any bank account. A saved youth account and a previous business registration prove neither eligibility nor ownership.
2. Choose the route below. Amazon alone needs no Archipelago credentials or running server. For direct or Etsy automation, use the main workspace under the adult's Mac account. Open Start Archipelago.command, finish Chief setup including capped API jobs and set the seller identity, bank and budget in Finance. With A$20 available keep at least A$10 protected. Chargeable model and mailbox use have separate limits. Never add money automatically or allow personal-card billing. If a provider requires an incompatible payment method or fees exceed available funds, leave the channel off.
3. In Settings → Commercial operations → Services and orders select the downloads you intend to sell and review each price. The original wildlife PDF requires the A$16 colouring offer. Confirm readiness and launch commercial reviews only when able to accept payment and deliver. This starts the commercial clock. The Etsy edition is a fixed PDF. Direct enquiries can request fixed editions or an individual service. See [direct sales setup](commercial-operation.md) for inbox, approval and bank requirements.

## Direct publication for all 50 businesses

1. Follow [direct sales setup](commercial-operation.md#hosting-the-buyer-page-and-delivery). Connect the authorised inbox, configure the isolated buyer domain and exact public email, approve the active demand test and start the main dashboard. Only expose the buyer port. An approved daily discovery search is optional and has its own allowance. Keep the Mac awake while serving buyers.
2. Open [the proof index](../artifacts/direct-editions/index.html). The index contains proposed prices and 150 files, including explicitly fictional exercises and variations that share source material. Check quality, rights, intended use and pricing. D in Seller Setup generates a private index for your current selection. Open its printed path before typing PUBLISH. This authorises only the displayed collection on the configured direct site. The six older utilities and supplier audit remain separate.
3. On the next eligible commercial review the scheduler releases a first verified edition for each selected template. Check S for the local record, then check /services, /products.rss and /sitemap.xml from another device. The release feed and individual pages include prices, descriptions and enquiry links. No private files, buyer details or sales metrics belong in the feed. Follow a link and inspect the draft subject without sending. A local release cannot establish public reach or traffic.
4. Qualify real enquiries in Sales and approve the exact draft. The subject identifies the chosen edition. The buyer replies with the exact acceptance line. Review the fixed product, leave the source field blank, confirm the order, share the invoice privately and confirm the exact cleared payment. The scheduler fulfils in batches of 20. Record verified costs before acceptance. Reversals block subsequent downloads. See [order handling](commercial-operation.md#completing-orders).
5. Ask Chief to check editions for a template. S shows recorded releases. X withdraws direct editions without cancelling standard offers, Etsy listings or existing orders. Changing the seller, catalogue, service selection or mandate requires a fresh review. A stale permission cannot authorise a different collection.

The scheduler can release a second edition after 48 hours with qualified demand. Positive completed contribution permits one additional approved edition per day while evidence remains favourable. This measures service revenue net of GST and verified direct costs before shared overhead. Losses, missing evidence, reversals or ten offers without completion hold promotion. No automatic advertising spend or new purchase authority follows. Discovery favours the highest ranked eligible service and retains exploration.

When profitable templates exhaust approved editions the capped Chief can propose one private successor per template. Choose A to review new drafts. Treat draft text as untrusted, inspect the exact output as plain text and check originality, scope, privacy, rights and price before approving. Rejection discards the private draft. Approval places the edition in the next eligible release queue. New material never goes from an unreviewed model response straight to a buyer. Model access, available approved budget and jobs determine whether a proposal is produced.

## Additional Etsy print editions

Choose E for available print templates and zero-based indexes. Choose T, enter the template ID and index, then edit the private design file whose path is displayed. Supply original sellerInput using the indicated format. Repeat T and inspect the actual PDF and preview. Built-in samples are rejected. The additional print adapters cover pet portraits, botanical art, bedtime sheets, digital paper, stock art, wall art, stickers, hobby shirt designs, word searches and reunion trivia. These are candidate formats and do not establish platform eligibility.

In etsy-review.json add serviceId as the exact template ID and edition as the numeric index. For the original wildlife book omit both keys. Follow the Etsy review and approval steps below for each listing, using the selected product's price and actual file details. Keep a private copy of each approved review for reconnecting after a pause. The same shop connection works across campaigns.

## Prepare the wildlife edition

Inspect [the files](../artifacts/marketplace-book/) and [review notes](../artifacts/marketplace-book/review.md). The included proof repeats five animal characters across eight scenes. The adult must verify the content, permissions, credits, suitability and rights. For Etsy, the seller must have a genuine creative role and prepare the listing themselves under [Etsy’s AI rules](https://www.etsy.com/hk-en/seller-handbook/article/1522733284810). A checkbox or cosmetic edit cannot establish that. Leave the proof private if in doubt.

Run commands in Terminal from this project directory. These commands prepare private files without contacting a shop.

```sh
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
node --import tsx scripts/etsy-seller.mjs init
node --import tsx scripts/build-marketplace-book.mjs --prepare-edition
```

Edit wildlife-prompts.json in the folder printed by init (normally ~/.archipelago). Use original creative challenges that match each page, 40 unique entries, 4–55 characters each, simple punctuation. Then run

```sh
node --import tsx scripts/build-marketplace-book.mjs --seller-edition
```

This replaces the generated files in artifacts/marketplace-book. Inspect every page and print a test page. Use the regenerated folder for publication. The original ZIP is a proof and does not update. Running the builder without options restores the original edition. Any change to the approved Etsy PDF or preview blocks pending uploads.

## Amazon paperback

1. In the parent's [KDP Bookshelf](https://kdp.amazon.com/en_US/bookshelf), create a paperback. Use listing.json for the matching title, subtitle, description and keywords. Check the author, publishing rights, categories, territories and ISBN decision. [Disclose generated text and images](https://kdp.amazon.com/en_US/help/topic/G200644110), including cover and interior.
2. Choose black ink on white paper, 8.5 × 11 inches and no interior bleed. Upload kdp-interior.pdf (82 pages) and kdp-cover.pdf (wrap with bleed). Check the official cover template, blank backs, margins and barcode in Print Previewer. Check print costs, price and royalties. Only the parent submits the reviewed edition.
3. Check the publication decision and subsequent sales and royalty reports in KDP. This app has no verified automatic KDP submission or royalty feed. A KDP upload is separate from Etsy. No recurring local task is required to fulfil a published print order.

## Etsy digital download

1. Open an Australian AUD shop with Etsy Payments under the parent's control. Review [fees](https://www.etsy.com/legal/fees/), including any shop setup charge, listing, multi-unit renewal, transaction, processing, applicable advertising, taxes and FX. No paid ads are started by the Chief. Check provider settings separately.
2. For app publishing the seller needs an [Etsy developer app](https://www.etsy.com/developers/register) approved for this use under [Etsy's API terms](https://www.etsy.com/legal/api/). Register a dedicated, controlled HTTPS callback with no query, fragment, access logging, analytics or redirects. A static blank page on an existing controlled host works for the manual return step. Never expose the dashboard. If you lack API access, the adult can instead list the PDF and preview manually in Shop Manager. Leave app publication disabled to avoid duplicates.
3. Edit the private etsy-app.json created by init. Enter keystring, sharedSecret, the exact redirectUri and numeric Etsy userId and shopId from the seller account or authorised developer tools. Keep file permissions at 600. Keep secrets, identity documents, authorisation codes and bank details out of chat and source control. Run

```sh
node --import tsx scripts/etsy-seller.mjs connect
```

Open the printed consent link, verify the app and approve shop read, listing read/write and transaction read. Paste the full returned HTTPS URL into the hidden local prompt only. The app checks the user, shop, AUD currency, location and payment onboarding. Credentials refresh during active work. Expired or revoked access and interrupted refresh can require reconnection.

4. Edit private etsy-review.json. Match the numeric userId and shopId. Write an original title (up to 140 characters) and description (50–5,000 characters) making the digital format, page count, any repeat motifs and usage terms clear. The publisher appends AI disclosure. Choose the correct numeric taxonomyId from [Etsy seller taxonomy](https://developers.etsy.com/documentation/reference/#operation/getSellerTaxonomyNodes). Describe the actual creativeContribution in at least 20 characters. Confirm adultOwner, rightsChecked, reviewedFiles, approvedEtsyApp and noPersonalCard individually only if true. The publisher declares that the seller created this design. Stop if that would be inaccurate.
5. Choose quantity 1–10. Start with 1 to minimise costs. Reserve the full batch in feeReserveCents, accounting for US$0.20 per listing or renewal, taxes and FX. The local floor is 50 Australian cents per unit. Increase it when needed. This allowance cannot cap Etsy's own charges. Enter a supportable expectedRevenueCents for the batch within quantity × the selected unit price in Australian cents. No sale is guaranteed. Do not inflate projections to pass the budget test.
6. Review the exact seller, files, price, quantity and disclosure. Enter the printed fingerprint at the request prompt.

```sh
node --import tsx scripts/etsy-seller.mjs review
node --import tsx scripts/etsy-seller.mjs request
```

7. The parent approves the matching Etsy purchase in Finance. Approval reserves the fee. Leave it approved until publication. Within seven days of requesting, the parent can explicitly authorise **real publication and real fees** by entering the same fingerprint below. Keep the dashboard running on an awake Mac.

```sh
node --import tsx scripts/etsy-seller.mjs enable
node --import tsx scripts/etsy-seller.mjs status
```

The saved switch survives normal restarts. The dashboard checks about every 30 seconds, creates a draft, attaches preview.jpg and etsy.pdf, checks the contents returned by Etsy and activates once. No per-order click is required. [Etsy makes the PDF available after payment confirmation](https://help.etsy.com/hc/en-us/articles/115013328108-How-to-Download-a-Digital-Item). Etsy handles checkout and deposits. Multiple units can incur automatic renewal fees when sold. Expiry renewal is off. Several approved campaigns can run in one shop. A scheduler pass handles one due campaign. Each has its own review, stock, fee reservation, listing and receipt checks. There is no automatic restocking, relisting or spending increase. P pauses all local Etsy campaigns. Re-enable each desired campaign individually with its matching review.

## Supervision and exceptions

Ask the Chief to check Etsy status or run the status command. Check observedAt and any problem before relying on a previous result. The scheduler polls roughly every 15 minutes, including after sellout. A paid gross amount excludes adjusted orders. Discounts, mixed carts and unclear matches require review. Confirm fees against Etsy's statement and reconcile deposits separately. No marketplace status credits the bank ledger, confirms a download or advances the payout goal. Refunds cannot recall downloaded copies.

To pause the local worker immediately, run

```sh
node --import tsx scripts/etsy-seller.mjs pause
```

Deactivate an existing listing on Etsy separately. A pause cannot recall an in-flight request. For review-required, inspect Etsy drafts, listings and fees before taking action. Never delete the operation database or create a second listing to resolve uncertainty. Changed mandates, expired approvals and uncertain writes can require manual reconciliation. Reconnect credentials after restores. Keep the original workspace offline during recovery.

## Finding buyers

For direct sales, connect the permitted sales inbox and optional approved daily search. Follow [buyer hosting](commercial-operation.md#hosting-the-buyer-page-and-delivery) to publish only the isolated buyer site. Test /services, /services/colouring, /robots.txt and /sitemap.xml from another device. Submit the public sitemap to the search engine for a verified domain. Search engines decide whether to index. The Chief can draft responses and fulfil confirmed orders. The owner still verifies consent, approves exact commercial messages and invoices, and verifies cleared bank payments. No cold outreach, traffic or income is assumed.
