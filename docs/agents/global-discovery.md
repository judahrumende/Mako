# International procurement discovery

The eight international feeds share one public SQLite index under
`ARCHIPELAGO_HOME/shared-discovery.db`. They use no paid search API.
The [World Bank](world-bank-feed.md), [European TED](europe-feed.md),
[Colombian SECOP II](americas-feed.md), [CanadaBuys](canada-feed.md) and
[Brazil PNCP and France BOAMP](brazil-france-feed.md)
notes document the publishers, cutoffs and identity limitations. These
are bounded samples. Published requests can be withdrawn or amended
before the next refresh. Neither titles nor buyer names prove eligibility.

The [Polish BZP API](https://ezamowienia.gov.pl/pl/integracja/) supplies up to
100 contract notices from each of four adjacent date windows. The
[Ukrainian Prozorro feed](https://api.prozorro.gov.ua/api/2.5/tenders)
supplies the latest 1,000 updates. The adapter checks up to 24 active tender
details, two at a time. It requires an eight-digit organisation identifier,
open tender period and matching notice ID. The start of bidding is the
observation date used for freshness. Neither feed is an exhaustive census.

## What each feed can prove about a notice

Record IDs carry a feed prefix. Dates become UTC epoch milliseconds. Each
status rule is an admission filter: a record that fails it is dropped
before publication.

| Feed | Native ID | Publication date | Deadline | Admitted only when |
| --- | --- | --- | --- | --- |
| world | `id` (`wb:`) | `noticedate`, date only, read as UTC | Submission date and time. No zone, so UTC+14 is assumed | Selected notice types with `notice_status` `Published` |
| europe | `publication-number` (`ted:`) | `publication-date`, start of day | Earliest lot deadline, start of day | `notice-type` `cn-standard` |
| americas | `id_del_proceso`, a process ID (`co-secop:`) | `fecha_de_publicacion_del` at UTC-05:00 | `fecha_de_recepcion_de` at UTC-05:00 | Accepting offers and `Abierto` |
| canada | `referenceNumber` (`ca-canadabuys:`) | `publicationDate`, start of day at a fixed UTC-05:00 | Closing time at a fixed UTC-05:00 | Status `Open` |
| brazil | `numeroControlePNCP` (`br-pncp:`) | `dataPublicacaoPncp` at UTC-03:00 | `dataEncerramentoProposta` at UTC-03:00 | `situacaoCompraId` 1 and proposals opened |
| france | `idweb` (`fr-boamp:`) | `dateparution`, start of day at a fixed UTC+01:00 | `datelimitereponse` with its own offset | `FNS` or `MAPA`, `APPEL_OFFRE`, `INITIAL` |
| poland | `objectId` (`pl-bzp:`) | `publicationDate` with its own offset | `submittingOffersDate` | `ContractNotice` not marked `outdated` |
| ukraine | Tender `id` (`ua-prozorro:`) | `tenderPeriod.startDate`, the start of bidding | `tenderPeriod.endDate` | `active.tendering` |

These adapters do not establish the following:

- None emits `withdrawn`, `renewed` or `renewedAt`. A notice that a feed
  stops admitting before its deadline is recorded as `sample-omission` and
  reads as `unconfirmed`. The reason is not recorded. Treat it as neither a
  cancellation nor a renewal.
- The history accepts authoritative withdrawal and renewal records, but no
  live source mapping supplies them. Add one only from a documented source
  field. Do not infer it from a title, a missing row or a changed date.
- No identity is shared between feeds, so the same tender in two feeds has
  two records. No adapter links a follow-up notice to its original.
- Buyer keys for world, canada and france come from names and stay
  provisional.

The organisation buyer index skips withdrawn and expired rows. Publication
history still records them. Skipping a row leaves any earlier organisation
entry and its recorded permission unchanged; it does not delete that entry.

## Configure the fleet

An active funded team with a bound service trial researches the assigned
approved offer worldwide during the open 14-day trial window. Future,
stopped and closed bindings provide no public scope. Teams without a
binding default to the approved catalogue worldwide. Method and plan numbers do not establish a narrower
service assignment. Use an explicit mapping to specialise a team's research.
Open demand experiments resolve only their assigned approved service.
A mapping alone never activates a Finder. To override automatic routing, create a private
`global-discovery.json` in the same fleet home as the dashboard. This example enables one approved service worldwide, overrides
the service and countries for one Business and excludes another.

```json
{
  "*": {"offers":["feedback-analysis"],"countries":["*"]},
  "replace-with-business-id": {"offers":["csv-cleanup"],"countries":["CA","CO"],"buyerTerms":["hospital","clinique"],"needTerms":["csv"],"excludeTerms":["internship"]},
  "replace-with-excluded-id": null
}
```

Replace the examples with actual IDs. Use the wildcard only when the
listed offers apply to all remaining Businesses. Country filters use
two-letter codes for the buyer or project, depending on the feed. ZZ is
unknown. With a file present, only matching entries apply. Missing entries,
invalid settings and explicit null exclusions disable shared public routing.
An approved service and an active Finder are required. The same mapping
controls procurement and the [other public channels](discovery-channels.md). No credentials, personal accounts or mailbox
permissions are needed. Keep existing Sellbird and UK source bindings
separate. Revoking access prevents new admissions. Historical evidence
remains visible for audit.

Optional `buyerTerms` match organisation names. `needTerms` match a title
or channel evidence. One phrase in each supplied list must match, and any
`excludeTerms` match removes the record. Each list holds 1 to 32 literal
phrases, each at most 96 characters. These filters apply to the shared
procurement and channel adapters. Anonymous topic research skips buyer-name
matching because it cannot identify an organisation. Country and topic
filters still apply. Unknown countries do not satisfy named country filters.

## How it runs

The dashboard checks at startup and every five minutes under a dedicated
fleet lock. Successful feeds are due hourly. Failed reads retry after five
minutes. A failed feed leaves its previous sample available for at most
24 hours after its last successful refresh. A successful replacement
removes notices missing from its sample. Missing from a sample does not
prove that the buyer cancelled. Only publications from the last 30 days
with a future deadline enter routing.

Up to four Node workers classify changed public titles against the existing
service catalogue. Only the titles go to workers. The matcher uses narrow
English service phrases and a small set of additional Spanish, French,
Portuguese and German phrases. Selected services also have Chinese, Japanese, Korean, Arabic, Hindi and Russian phrases. It cannot interpret all languages. Survey
commissions may suggest follow-up analysis work. That hypothesis requires
independent review. The Manager must check the original scope, date,
buyer identity and supplier eligibility. Verified evidence can use the
existing authorised tender snapshot workflow. No title grants contact
permission, triggers a bid or earns a first-relevant credit.

The database stores one current record per source notice. The routing index
is shared across equivalent filters. Changing a profile or rebuilding the
store resets its cursor. New revisions invalidate old pages. A Business
receives only scoped matches through normal 500-row Finder handoffs.
Those admitted matches still have private audit and qualification records.
Private customer records, Sellbird workspaces and payment details never go
into the public index. Independent systems can identify the same buyer in
different ways. Resolve aliases before counting a portfolio union.

## Reproduce on Node 22

```sh
node --import tsx scripts/bench-global-discovery.mjs --live
MAKO_SHARED_SCALE=1 pnpm exec vitest run src/__tests__/shared-discovery.test.ts
```

The live benchmark creates and removes a temporary fleet. To repeat both
the routing and ledger checks on the same data, capture only the projected
public metadata. The snapshot is time-sensitive.

```sh
export MAKO_GLOBAL_SAMPLE="$(mktemp -d)/public"
node --import tsx scripts/capture-global-sample.mjs "$MAKO_GLOBAL_SAMPLE"
node --import tsx scripts/bench-global-discovery.mjs "$MAKO_GLOBAL_SAMPLE"
pnpm exec vitest run src/__tests__/discovery-bulk.test.ts
```

## Fleet proof and latest sample

Under Node 22 run `node --import tsx scripts/check-discovery-proof.mjs 7`
against the operating fleet. It tests each currently active Business for
100,000 first-relevant buyer IDs per completed UTC day over the last seven
days. The current day is shown separately. A day with no admission counts
as zero. A shortfall, fewer than 3,000 active Businesses or no operating
ledger yields exit 2. Execution errors also fail the check. The ledger
must be from the real running fleet. This check cannot independently audit
source accuracy or confirm that a Business traded continuously.

The earlier six-feed [snapshot result](international-sample.json) uses 3,000 distinct
simulated combinations of 56 offers and country filters, including worldwide
profiles. It exercises public routing, the acquisition credit rules and replay.
It does not provision any real teams. Six live samples produced 5,563 notices.
The index retained 5,281 notices with 3,678 source-specific buyer keys across
96 known countries. One title suggested a possible match. Neither of the
two disposable Finder ledgers recorded any relevant buyers. The four live
channel probes separately yielded 1 community question, 48 projects, 4 issues
and 50 job ads, with no named catalogue matches. These are snapshots over
different publication windows. They cannot be extrapolated to daily supply.

## Earlier four-source results on 20 December 2026

The adapters returned 1,717 notices. The common freshness and validation
checks retained 1,435 notices from 95 known country codes, with 1,032
source-specific buyer keys. World Bank departments and Canadian contracting
entity names have provisional identities. The total includes 816 TED, 232
World Bank, 218 Colombian and 169 Canadian notices. Replaying the same
sample produced zero new or changed notices.

The benchmark distributed 3,000 simulated worldwide profiles over 56
catalogue offers. One survey procurement event produced one unverified
research candidate for each of 54 profiles with the same offer. The other
2,946 profiles received zero. There were no exact service matches before
adding the follow-up survey research rule. The two disposable Manager
ledgers admitted one research candidate for feedback analysis and zero
for CSV cleanup. Both recorded zero relevant, qualified or contactable
buyers. No real businesses were provisioned, contacted or charged.

A separate synthetic run indexed 100,000 distinct invented matching titles
in 1.215 seconds with four workers. It routed and counted 3,000 identical
profiles in 184 ms. Reading one shared profile through the adapter took
557 ms and the database occupied 29,790,208 bytes. Only one shared pool
was read. The test did not perform 300 million private admissions or
measure a full day of new supply. The 100,000 first-relevant daily goal
per Business remains unmet.
