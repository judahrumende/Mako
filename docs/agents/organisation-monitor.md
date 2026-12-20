# Global organisation monitor

The running dashboard shares a local SQLite directory across eligible
Businesses. A source and its external key identify a record within the
permitted scope. Two feeds can describe the same organisation. A location
can represent a single branch. Directory counts therefore measure source
records, with no assumption of unique buyers or permission to contact them.

## Set up discovery

1. Enable an active Finder and select its approved offers, countries and
   customer segments using [global discovery](global-discovery.md).
2. The shared public feed refresh indexes procurement buyers. The
   [registry adapters](organisation-registries.md) rotate bounded GLEIF and
   French register samples. OpenStreetMap requires a local extract.
   Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL.
3. Configure [approved sites and job boards](organisation-sites.md) to
   follow Greenhouse, Lever, public pages and Common Crawl URL observations.
   The first job board snapshot establishes a baseline. Added titles can
   generate research candidates. An empty board can retire a previous match.
4. Use [permitted imports](organisation-imports.md) for Companies House,
   national registers, associations, government catalogues, seller directories
   and technology exports. Refresh exports locally when the publisher updates
   them. Importing a file does not connect a marketplace account.
5. Configure the [inbound buyer pages and inbox](inbound-buyer-pages.md).
   Running the scanner does not publish the website or send mail.

The dashboard checks due work while public research is enabled. Each
monitor pass selects up to 90 due site sources per provider (360 total). Direct sites and boards
are due after one hour, registries and crawl lookups after 24 hours.
Failures back off for one to 24 hours. The monitor uses a fleet lock and
persists deadlines. A stopped server cannot monitor changes.

## Inspect results

Use the authenticated owner GET endpoint
`/api/commercial-operation/finders?businessId=ID&view=organisations`.
Use `view=organisation-changes` for the newest active revisions, with
before and after text when available for the same identity and segment.
Both support `q`, two-letter uppercase `country` and `offset`. Follow
`nextOffset` for the next 50 rows. The changes view excludes expired,
superseded and revoked observations. An observation lasts at most seven
days from indexing and 30 days from publication when dated. Replaying
unchanged data does not renew it. Research candidates require review.

## Verification

The [measured sample](organisation-sample.json) used 5,281 procurement
notices from six feeds, registry data, a UK company file sample, an OSM
extract and two public job boards. The two job boards were unchanged on
repeat inspection. Common Crawl returned HTTP 504 twice and contributed
no records. An oversized website was rejected by the page reader.

Run with Node 22 on fresh projected inputs. The folder contains one
`mako-FEED.json` array per global feed. Optional registry and board files
map feed names to projected rows. The UK sample is an array of mapped rows.

```sh
node --import tsx scripts/bench-organisation-index.mjs ./notices ./registries.json ./uk.json ./boards.json
node --import tsx scripts/check-discovery-proof.mjs
```

The benchmark uses a disposable directory and 3,000 simulated combinations
of offer and market. The second command reads the operating fleet separately.
A short replay cannot demonstrate daily supply. A live acceptance run needs
3,000 distinct enabled Businesses and sustained observations across full UTC
days. Check the first relevant count for each Business individually.

## Operating measurements and evidence

The dashboard records the previous complete five-minute interval for active
Finders every five minutes. Counts use the first-relevant ledger and exclude
disputed identities. The service retains eight days. A missing interval is
different from a measured zero. No zero is inserted for an inactive Finder.
Use the local owner endpoint
`/api/commercial-operation/finders?businessId=ID&view=performance` to see
the last 24 hours, missing windows, authorised inbox scope and configured
analytics schedules. Configuration does not establish a successful provider
read. For daily acceptance, rerun the ledger proof because identity review
can change which records count.

The Manager can give an existing research candidate up to three extra
priority points using the Business's last 90 days of original enquiries
and up to 100 recent accepted proposals. Paid outcomes require a linked
buyer and trial, a matching checkout and positive verified net receipts.
AUD and USD are assessed separately. Missing payment data permits only
enquiry-based ranking. Results cannot qualify a buyer, approve contact or
authorise a payment. This is a ranking heuristic. Its effect on conversion
has not been established.

## Expanded live capture on 20 December 2026

The [eight-feed run](expanded-procurement-sample.json) accepted 5,517
notices with 3,899 source buyer keys. It used a fresh capture after an
earlier French request timed out. Poland supplied 212 notices and Ukraine
24. The [combined directory run](expanded-discovery-sample.json) reused
same-day register, local extract and career-board observations alongside
that capture. It recorded 4,750 source records across 100 known countries.
Of 3,000 simulated offer and market combinations, 2,184 had directory
coverage, zero had matching titles or changes and zero gained prospect
credit. No operating Business was tested. Two disposable Finder ledgers
also received zero matches. No commercial operation ledger existed locally.

The separate public-channel probe observed one community item, 49
freelance postings, four GitHub issues and 50 job notices. None produced
a named candidate for an approved service. Anonymous items remain aggregate.

Multilingual rules match operations and deliverables, reject explicit
negation and exclude unsupported work such as collecting survey responses.
They can miss unfamiliar wording. A title match is a research signal.
Only supported evidence from an eligible source such as an original
enquiry or an eligibility-checked tender can earn first-relevant credit.
Repeatedly testing directory records alone cannot establish daily yield.
