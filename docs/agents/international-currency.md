# International pricing and delivery

Buyer pages retain the approved AUD price and quote routing. Individual
offer pages also show indicative prices in supported currencies when a
recent European Central Bank reference rate is available. The rate date
and source appear in the expanded price list. The estimate excludes bank
fees and does not change invoice currency or the amount due.

The delivery listener refreshes the public ECB feed in the background.
The first request after a restart may show an unavailable notice until
the refresh completes. A failed refresh leaves a previously valid rate
available for up to seven days. No credentials or payment actions are used.

Delivery information is available in English, Spanish, French and
Portuguese. The seller confirms the file language and delivery method
during the quote. When configured, the existing invoice includes the
private download link. Payment verification and processing remain required
before the buyer can download the file.

The ECB publishes reference rates for information purposes. See
https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html

## Private buyer portal

The existing `/download` and `/order` pages offer English, Spanish, French
and Portuguese. The initial language follows the browser preference. The
selector changes the page in place, preserving the private URL fragment
and any unsent correction text. The token travels in the existing
same-origin request body. Language selection does not change order terms.

Agreed milestone orders show each stage and its current payment and
availability status. Eligible stages use the existing protected download
and correction endpoints. Stage names and filenames retain the agreed
original wording. Final milestone acceptance continues to require the
existing separate evidence process.
