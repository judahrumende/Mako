# Colombia SECOP II public procurement

The [SECOP II process dataset](https://www.datos.gov.co/Contracts/SECOP-II-Procesos-de-Contrataci-n/p6dx-8zbt)
is published by Colombia Compra Eficiente on the
[Colombian open-data portal](https://www.datos.gov.co/api/views/p6dx-8zbt.json).
The [SECOP public search guide](https://www.colombiacompra.gov.co/secop/secop-ii/busqueda-publica)
explains how to inspect the underlying process.

The adapter requests up to 2,000 recently published processes in the
presentation-of-offers and open states with a future receipt deadline.
The query projects the buyer NIT, buyer name, process ID, title, publication
date, deadline, status and official link. It does not request contact fields.
The parser rejects missing identifiers, stale records, expired deadlines and
unrecognised URLs. Colombian local timestamps are interpreted as UTC-05:00.
The response is limited to 8 MiB and 30 seconds.

A NIT identifies a buying organisation. Multiple notices may refer to one
organisation. Public status can lag amendments or cancellation. Verify the
current notice, eligibility, location and offer fit before treating it as a
qualified prospect. The adapter grants no permission to contact a buyer.
The first page is a bounded sample and is not a complete inventory. The
source title is Spanish and requires language-aware matching for best coverage.

On 20 December 2026, a live read returned 218 accepted notices representing
142 distinct NIT identifiers. The source count for the 30-day window was 218.
An unbounded publication window returned 249 open notices with future deadlines. No bids or messages were sent. Counts change
with the source. Run the focused test with Node 22 using

```sh
pnpm exec vitest run src/__tests__/americas-feed.test.ts
```
