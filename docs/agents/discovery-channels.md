# Discovery channels

Mako routes scoped evidence through the Customer Finder. The shared public
feeds require the approved offers and country scopes in
[global discovery](global-discovery.md). Private imports remain within the
specified Business. The Manager receives bounded aggregate research examples
and scoped buyer signals. An unverified signal earns no relevant credit.

| Channel | Input | Limits |
| --- | --- | --- |
| Community | Ask HN public search | Questions are aggregate research. Individual accounts are not buyers. |
| Freelance | Freelancer public project feed | Budget and expiry are retained. Unverified buyer identity remains aggregate research. |
| GitHub | Public issue search | Organisation issue signals require independent offer and buyer verification. |
| Jobs | Jobicy public remote jobs | Hiring signals do not establish intent to purchase. |
| Ecommerce | Authorised public product or enquiry pages | Page signals stay aggregate. Import permitted named enquiries separately. |
| Website | Authorised buyer-owned public pages | Configure URLs and approved services. The scanner checks visible text for a specific problem. |
| Search | Search Console query CSV | Property-level impressions and clicks remain aggregate. |
| Reviews | Authorised public review pages or scoped research imports | Competitor complaints remain aggregate. |

Public feeds refresh hourly while the dashboard runs and an active Business
has an automatically assigned or explicitly mapped approved offer. Failed feeds retain their last successful
sample for up to 24 hours. The feeds cover bounded samples. Source terms,
geography and supported offers can limit results.

## Private analytics

[Google Search Console and eBay](authorized-analytics.md) support approved
API reads and daily scheduling. The CSV option remains available offline.
See [international pricing and delivery](international-currency.md) for
the buyer experience after an enquiry.

## Configure public website research

Create `channel-websites.json` in the fleet home. Each entry grants research
for one Business and an approved service. Use the actual buyer domain and
record why the page is permitted for research.

```json
[
  {
    "businessId": "replace-with-business-id",
    "channel": "website",
    "url": "https://buyer.example.org/report",
    "buyer": "Buyer organisation",
    "buyerId": "domain:buyer.example.org",
    "country": "CA",
    "locale": "en-CA",
    "serviceId": "csv-cleanup",
    "permission": "Owner verified public research use"
  }
]
```

The example URL is illustrative. Use a real public HTTPS page. The scanner
accepts up to 9,000 entries in 16 MiB and checks at most 36 configured pages per five-minute cycle, with one hour
between checks. Requests use the existing public page address validation.
Redirects outside the exact authorised URL fail closed. Named website signals require the buyer domain and matching evidence.
Ecommerce and review pages produce aggregate research only. Removing or changing an entry invalidates
its Finder evidence immediately. Failed reads leave prior evidence until its
expiry. A successful read without a matching problem withdraws the signal.

## Import permitted research

Use Node 22 and the same `ARCHIPELAGO_HOME` as the dashboard. The import
requires a Business with a Finder and an approved service match. Use only
permitted source material. Store the following JSON in a private local file.

```json
{
  "businessId": "replace-with-business-id",
  "channel": "website",
  "permission": "Owner verified permission to research this public page",
  "records": [{
    "channel": "website",
    "id": "stable-source-record-id",
    "buyerId": "domain:buyer.example.org",
    "buyer": "Buyer organisation",
    "country": "CA",
    "locale": "en-CA",
    "title": "CSV cleanup needed",
    "url": "https://buyer.example.org/report",
    "published": 1797724800000,
    "expires": 1798329600000,
    "evidence": "The buyer reports duplicate CSV rows.",
    "strength": "signal"
  }]
}
```

Replace the sample with real observations and UTC epoch milliseconds.
Use `aggregate` with empty buyer fields for anonymous research. Search
and reviews always require aggregate evidence. The same record reimports
without duplication. A changed record replaces the earlier version.
Withdraw a scoped record through `withdrawChannelEvidence` when its
permission or evidence changes. Imported records expire after 30 days
or their earlier deadline.

```sh
node --import tsx scripts/import-channel-evidence.mjs /private/path/research.json --confirm-research
node --import tsx scripts/import-search-console.mjs BUSINESS_ID https://example.org/ /private/path/queries.csv 2026-12-20 --confirm-property
```

The Search Console command accepts a Top queries CSV with Clicks and
Impressions. The owner confirms the property and export date. Query
statistics remain within the Business and never identify a buyer.

## Buyer pages and verification

The shared storefront serves English at `/services`, Spanish at
`/es/services`, French at `/fr/services` and Portuguese at `/pt/services`.
Each offer has a stable URL under each language. The sitemap and alternate
links advertise these URLs. Check that a public host forwards the language
prefixes, robots.txt and sitemap.xml to the buyer listener. Private previews
and payment routes stay separate. Prices remain in AUD. Confirm the language
of the deliverable before accepting a request. Technical instructions and
approved custom edition text can remain in English.

Run `node --import tsx scripts/probe-public-channels.mjs` under Node 22
to sample the four public APIs in a disposable database. Counts change with
source availability. The probe checks replay, and sends no enquiries.
Run `MAKO_BROWSER=1 pnpm exec vitest run src/__tests__/international-offers.test.ts`
to check the storefront in Chromium and WebKit.

Review research highlights the same trimmed, case-normalised complaint title
for an offer across distinct page URLs. A repeated title may be syndicated.
The count describes pages and gives no evidence of distinct reviewers.
