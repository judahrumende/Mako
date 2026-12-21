# UK public procurement discovery

Mako reads the public OCDS release APIs for [Find a Tender](https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages) and [Contracts Finder](https://www.contractsfinder.service.gov.uk/Published/Notices/OCDS/Search). The [Cabinet Office guide](https://www.gov.uk/government/publications/open-contracting) describes the two datasets and identifier limitations. The API responses identify the Open Government Licence v3.0. Attribute the Cabinet Office and link the original notice when presenting evidence. See the [licence](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).

The adapter requests a seven-day window. FTS requests up to 100 releases and Contracts Finder uses the default first page. It checks the latest release per process in the returned page, active tender status, a future deadline, a buyer identifier and an official notice URL. It keeps only the title and organisation details required for research. It does not retrieve attachments, contact details or supplier records. Requests have a 30-second deadline and a 12 MiB response limit.

A release is a procurement lead, and eligibility still requires review of the notice and the business's approved offer. Many notices require UK supplier eligibility or a scope beyond Mako's catalogue. Public listing gives no email permission. The same process can appear in both feeds. Buyer IDs can differ between services and Contracts Finder sometimes identifies a procurement platform rather than the buyer. Resolve those cases before counting unique organisations.

The adapter samples a bounded window and cannot establish full inventory or current status outside that page. A later cancellation may fall outside the returned results. Confirm the current notice and eligibility before any submission. Respect published service limits and the [official API guide](https://assets.publishing.service.gov.uk/media/5e99b67dd3bf7f0318cff3b8/Guide-to-Open-Contracting-Data-Standard-implementation-on-Contracts-Finder-V.2.1.pdf). No payment or credentials are required for the public endpoints.

## Live smoke test

On 20 December 2026, bounded reads returned 16 active FTS notices from 16 buyer IDs and 27 Contracts Finder notices from 21 buyer IDs. These are observed notice counts before offer matching and eligibility checks. No contacts, messages or bids were made. Counts change as notices expire and are amended.
