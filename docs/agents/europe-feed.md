# European public procurement

The [TED Search API](https://docs.ted.europa.eu/api/latest/search.html) is a public
search endpoint maintained by the Publications Office of the European Union.
The adapter calls the anonymous [v3 search endpoint](https://api.ted.europa.eu/v3/notices/search)
for standard competition notices published in the last seven days with a
future tender deadline. It requests up to twenty pages of 250 notices with a 500 ms delay between
requests, a 30-second per-request timeout and an 8 MiB per-response limit.
Publication numbers are deduplicated across pages. A timeout or invalid
response fails the read. The caller controls the overall abort deadline.
See the [TED search limits](https://docs.ted.europa.eu/ODS/latest/reuse/search-api.html)
and [fair usage policy](https://ted.europa.eu/en/news/fair-usage-policy-on-ted).

The parser requires a publication number, a single buyer identifier and name,
a country code, a title and a future deadline. The country is mapped from
ISO alpha-3 to alpha-2 where known. An unmapped code is marked ZZ. A date-only
deadline is interpreted at the start of that date in the supplied timezone,
so notices expiring today may be omitted. The link points to the official
notice. Buyer identifiers are namespaced by TED country and are not proof of
identity across other sources. No contact fields are requested or retained.
The notice title is often translated by TED, with the original language
included. A title alone cannot establish offer fit or eligibility. Amendments
and cancellations may appear separately and should be checked on the notice
before taking action.

On 20 December 2026 the earlier 1,000-notice query returned 816 usable notices with
746 distinct buyer IDs across 31 country codes. These are candidate opportunities
and do not imply permission to contact, a purchase, or verified fit. The sample
is not a full census of active European notices.

Run the parser and HTTP fixture tests under Node 22 with
`pnpm exec vitest run src/__tests__/europe-feed.test.ts`.
