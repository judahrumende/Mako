# Demand-driven business creation

Start the local dashboard with an enabled commercial mandate and an approved
Worldwide digital service test. The automatic global research policy applies
when there is no custom global-discovery.json. A Business-specific grant is
never reused for a new Business. The public procurement scheduler can start
before the first Finder exists. Once assigned, at least one active Finder
is required to continue those shared reads.

At commercial review, Mako groups open [procurement notices](global-discovery.md)
by deliverable. Remote services use a worldwide group. Physical services
use a country group. It counts connected buyer identifiers and normalized
names conservatively. Names can still conflate unrelated buyers or miss
aliases. Two distinct buyer signals are the default evidence threshold for
a proposal. Counts measure buying organisations by title, with no claim of
eligibility, interest in Mako or permission to contact.

The Chief receives up to ten summaries with curated labels and counts.
The owner can inspect current proposals and example notices at
`GET /api/commercial-operation/ventures?view=demand&offset=0`. The owner
view recomputes a preview from the public index. The commercial cycle
persists private drafts only within an authorised portfolio.

- A capability gap stays private. Mako recognizes seven additional needs,
  including custom software, website design and graphic design. A proposal
  still needs a delivery workflow, pricing, testing and authorisation.
- An existing service needs approval and a nonnegative commercial ranking.
  The commercial review checks the parent, open experiments and available
  capacity. Direct buyer evidence has priority over public proposals.
  The trial inherits the parent's channel and has zero new spending and loss
  allowances. The existing lifecycle reconciles the trial into a venture.
- Public research alone creates no sales contacts and grants no sending,
  payment, funding or publication rights. Loss of support pauses public-only
  acquisition. Existing lead assignments and delivery obligations stay intact.
  No active business is repurposed merely to reach a fleet-size goal.

The default limit is 3,000 concurrent ventures. Set
`MAKO_VENTURE_CAPACITY` consistently across processes before startup to
change it to an integer from 1 through 10,000. Lowering the limit blocks
new admissions until there is room. It does not force retirements. The
configured ceiling does not establish operational throughput.

## Reproduction

Use Node 22. Use a new directory for each public capture.

```sh
sample="$(mktemp -d)/public"
node --import tsx scripts/capture-global-sample.mjs "$sample"
node --import tsx scripts/bench-demand-businesses.mjs "$sample"
node --import tsx scripts/bench-global-discovery.mjs "$sample" "$sample/profiles.csv"
MAKO_DEMAND_CAPTURE="$sample" pnpm exec vitest run src/__tests__/parallel-commercial.test.ts
node --import tsx scripts/check-discovery-proof.mjs 7 --per-business
```

An optional second folder argument to the demand benchmark supplies an
earlier capture. Both are filtered for freshness at replay. The ledger
command separately checks active Finders. Its per-Business array follows
the UTC dates in the daily summary, including the incomplete current day.
It exits with status 2 when the target is unproven.

## Measured results

The [fresh eight-feed capture](demand-business-sample.json) on 20 December
2026 contained 5,517 accepted notices and 3,899 source buyer keys.
The commercial cycle in a disposable authorised test workspace saved 14
private drafts. None could become a supported service trial. The earlier
same-day comparison found two new source buyer keys across the whole
capture and zero additional buyers for the 14 draft groups. This is a
snapshot comparison. It cannot establish a daily rate. The category rules
were developed with this family of samples, so the counts are exploratory.
The separate [3,000-profile run](demand-profile-sample.json) generated no
title matches for the current 56 offers. No operating fleet was available.

| Proposed business | Market | Candidate buyers | Example notice |
|---|---|---:|---|
| Office and building cleaning | France | 12 | [Source](https://ted.europa.eu/en/notice/-/detail/876793-2026) |
| Grounds maintenance | France | 10 | [Source](https://ted.europa.eu/en/notice/-/detail/876855-2026) |
| Office and building cleaning | Germany | 8 | [Source](https://ted.europa.eu/en/notice/-/detail/876012-2026) |
| Custom software development | Worldwide | 5 | [Source](https://ted.europa.eu/en/notice/-/detail/873277-2026) |
| Graphic design | Worldwide | 4 | [Source](https://ted.europa.eu/en/notice/-/detail/873983-2026) |
| Grounds maintenance | Netherlands | 4 | [Source](https://ted.europa.eu/en/notice/-/detail/876159-2026) |
| Grounds maintenance | Poland | 3 | [Source](https://ted.europa.eu/en/notice/-/detail/876933-2026) |
| Print production | France | 3 | [Source](https://www.boamp.fr/pages/avis/?q=idweb:26-123161) |
| Website design and delivery | Worldwide | 3 | [Source](https://ted.europa.eu/en/notice/-/detail/872835-2026) |
| Grounds maintenance | Belgium | 2 | [Source](https://ted.europa.eu/en/notice/-/detail/872844-2026) |
| Grounds maintenance | Italy | 2 | [Source](https://ted.europa.eu/en/notice/-/detail/876278-2026) |
| Office and building cleaning | Belgium | 2 | [Source](https://ted.europa.eu/en/notice/-/detail/871957-2026) |
| Office and building cleaning | Spain | 2 | [Source](https://ted.europa.eu/en/notice/-/detail/873605-2026) |
| Office and building cleaning | Poland | 2 | [Source](https://ted.europa.eu/en/notice/-/detail/872533-2026) |
