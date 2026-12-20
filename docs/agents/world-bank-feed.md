# World Bank procurement notices

The adapter reads the free public [World Bank procurement search API](https://search.worldbank.org/api/v2/procnotices). Each refresh requests up to two pages of 500 published requests for expressions of interest, invitations for bids and invitations for prequalification, ordered by notice date and ID. A short page ends the category scan. The adapter requests only the required metadata and deduplicates notice IDs across pages and categories. The bounded sample covers worldwide projects and is not an exhaustive crawl. Use the [official notice page](https://projects.worldbank.org/en/projects-operations/procurement-detail/OP00487910) to check procurement requirements and eligibility.

The adapter requires a named organisation or department, a recognised country and a future deadline. It excludes awards, cancelled notices and individual contact names. The organisation field describes the notice's contact department and may differ from the contracting authority. Its country and name form a provisional identity that requires verification before merging buyers. A project may use different department names across notices.

The API provides a local deadline time without an offset. The adapter subtracts 14 hours from that time for a conservative UTC cutoff. A missing time uses the start of the date. This can exclude still-open notices. Publication dates have day precision. The notice description is used as the title. Full notice HTML and contact details are discarded.

Attribute the World Bank and link the original notice. See the [World Bank procurement dataset](https://financesone.worldbank.org/d/DS00979) for CC BY 4.0 attribution information. Public listing conveys no permission to contact anyone or bid.

## Live sample

On 20 December 2026, the bounded live refresh returned 282 accepted notices across 70 country codes, with 158 provisional organisation identities, in the expanded bounded sample. Results change as notices are published and expire. No offer matching, eligibility, customer intent beyond the stated procurement or payment was established by this adapter.

## Verification

Run `pnpm exec vitest run src/__tests__/world-bank-feed.test.ts` under Node 22. The live fetch can be checked with `node --import tsx` and the exported `fetchWorldBank` function. The adapter sets a 30-second timeout per request and limits response bodies to 8 MiB.
