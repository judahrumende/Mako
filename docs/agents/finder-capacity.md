# Finder capacity evidence

Run from the repository root with Node 22 and the installed dependencies.

```sh
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
ARCHIPELAGO_CAPACITY_BENCH=1 pnpm exec vitest run src/__tests__/finder-capacity.bench.test.ts --minWorkers=1 --maxWorkers=1 --reporter=verbose
pnpm exec vitest run src/__tests__/discovery-{scheduler,signals,inbound,requests,directory,tenders,marketplace,referrals}.test.ts src/__tests__/customer-finder.test.ts src/__tests__/acquisition-measures.test.ts --minWorkers=1 --maxWorkers=1
```

## Focused synthetic source profile, 1 January 2027

Repeat the new bounded fixture and the durable scheduler suite without running
the multi-minute volume cases:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH ARCHIPELAGO_CAPACITY_BENCH=1 pnpm exec vitest run src/__tests__/finder-capacity.bench.test.ts -t "reports fixture-only source latency" --minWorkers=1 --maxWorkers=1 --reporter=verbose
PATH=/opt/homebrew/opt/node@22/bin:$PATH pnpm exec vitest run src/__tests__/discovery-scheduler.test.ts --minWorkers=1 --maxWorkers=1 --reporter=verbose
git diff --check
```

One local run completed the focused fixture in 495 ms and the scheduler suite
in 4.63 seconds (13 tests passed). Values emitted under `CAPACITY
synthetic-source-profile` are test fixtures, not vendor measurements. For that
run, the UTC day was `2027-01-01`; `AUD synthetic cents` is only a display
convention. There was no provider price or real spend. The source reads took
about 0.040 ms (healthy, three pages), 33.141 ms (slow, one page), 0.020 ms
(fleet quota, one page), 0.003 ms (malformed paid reply) and 0.003 ms
(zero-cost outage). The reported latency includes this test's adapter call
boundary; it does not measure source infrastructure. Adapter processing was
reported separately. Page latency uses the same read boundary because the
fixture has no streaming page-fetch and parse stages to distinguish.

The healthy source reserved 9 synthetic cents and reported 6 across three
completed pages, with 15 raw observations. The slow source reserved 3 and
reported 2 for one page and one raw item. The fleet quota source reserved and
reported 3 for one page and one raw item; two other Businesses were held at the
one-page fleet allowance. Each of the three Businesses still completed one
healthy page. In the run recorded below, Business-level measurement showed
(raw, duplicate, relevant, qualified, contactable) counts of `(6, 1, 3, 3, 1)`,
`(5, 1, 2, 2, 1)` and `(6, 1, 3, 3, 1)`. The source rows separately attribute
six healthy first-relevant/qualified buyers and three explicitly contactable
buyers, one slow-source qualified buyer, and one quota-source qualified buyer.
Contactability is explicit: unknown permission does not count as permission to
contact. Same-time first-relevant ties remain unattributed and are shown as a
separate count.

The malformed paid reply had one synthetic cent reserved and no reported cost;
it remained unresolved because a malformed result cannot prove whether a paid
request was dispatched. The zero-cost source outage failed and recorded no
cost. These persisted states are distinct from a rejected prospect: one
healthy page also included stale and unsuitable records, which did not count as
relevant; an alias replay was counted as a duplicate. The displayed latencies
are a single short run and can vary with local scheduling.

This slice does not claim aggregate simulation as real source capacity or
prove fairness when several live sources are slow, costly, permission-limited
or unavailable. It establishes only that a deliberately skewed three-Business
fixture retained equal healthy-source page progress while a separate
one-page fleet quota held two Businesses. Existing scheduler tests separately
verify persisted free-page retry after restart, paid uncertainty and
reconciliation over UTC rollover, quota limits, stale/mismatched trial
requests, permission changes, late leases and cursor preservation. The larger
ten-Business fixture separately includes same-page replay; the new focused
fixture combines alias, stale and unsuitable evidence with quota, malformed
paid-result and outage outcomes. No test here combines a process restart, UTC
rollover and changed-cursor transition into one scenario. Those cross-
transition combinations remain unverified here.

## Current scheduler and real-data checks, 20 December 2026

The 3,000-Business target is unmet. It requires 300 million first-relevant
Business matches a day. Even with perfect yield and full pages that means
600,000 pages and an average of 3,472.23 matches per second, rounded up.
Portfolio-wide unique buyers are a separate count.

Standard discovery still takes at most four pages per 30-second review.
This limits that path to at most 5.76 million observations per day before
provider or source limits. Local, zero-cost feeds now use a separate fleet
lock and timer. Every 30 seconds the worker rotates through eligible
Business/source pairs in waves of four, stopping after 4,096 turns or when
12 seconds have elapsed between waves. It rechecks scopes, Finder status,
allowances and cursors. A wave in progress can overrun. Dashboard work,
SQLite locks and other source leases all affect available time. Reaching
the target entirely in these windows requires about 8,681 relevant records
per active second. The turn limit is a safety bound, not measured capacity.

[Reproduction and source setup](open-discovery.md). Tests used the 16 December
ASIC snapshot. The first 100,000 distinct eligible ACNs had extract digest
`ab361343368e6876160c65e7653a8593ec8e60f44f73458c109710ffe3abf6a9`.

* One test Business processed 200 real pages through the scheduler, identity
  index and acquisition ledger in 85.847 seconds over seven invocations
  on the final run (95.735 seconds over eight in the earlier run).
  It recorded 100,000 first-seen companies, zero relevant, zero qualified,
  zero contactable and a 100,000 shortfall. A replay added no pages.
* The separate scheduler stress assigned one full page to each of 3,000
  simulated positions. Two invocations took 23.606 seconds in total and
  recorded 1.5 million receipts with peak concurrency four. Each ACN was
  used 15 times. Authority and downstream admission were simulated. This
  tests fair dispatch and durable scheduling only.
* Two UK feeds returned 43 active notices before deduplication across
  services. No title matched the six services checked. This is one bounded
  sample. See the [procurement limits](open-procurement.md).

Both performance tests invoke the scheduler directly without timer sleeps.
No 24-hour load test or 300-million-row run took place. The earlier 685 MiB
per 200,000 synthetic admissions would extrapolate to roughly 1 TiB for one
day at target if storage scaled linearly. This is a planning estimate.
Avoid duplicating whole directories across the fleet. Production needs
sufficient new demand evidence, shared evidence storage, partitioned
admission and a measured retention budget before a sustained trial.

## Earlier synthetic 100,000 target verification

The two-Business run used two isolated funded Manager fixtures and synthetic
request pages. Each Business admitted 100,000 distinct relevant buyers. The
portfolio union was 199,000 because 1,000 buyers were shared. Two replay pages
earned no extra credit. The 402 pages required 201 scheduler invocations.
Local admission took 219.79 seconds with peak RSS of 269 MiB and 685 MiB of
SQLite data. The test advances the supplied scheduler time. At one invocation
every 30 seconds, 201 invocations require about 101 minutes before overhead.

A separate single-Business run imported 100,000 synthetic buyer-owned public
signals through the registered adapter and default source registry. Import took
18.809 seconds, 200 scheduler invocations took 121.977 seconds and measurement
took 3.794 seconds. SQLite occupied 576 MiB. The acquisition read confirmed
100,000 first-relevant organisations, zero qualified requests and zero
contactable buyers. The 30-second clock was advanced in the test. No external
company, mail, payment or permission was created. These are processing tests.
They cannot establish sustained daily acquisition, available disk for ongoing
retention, or provider inventory. The MCP fixture is tested separately.

To repeat just the two volume cases, append
`-t '100,000 new relevant|registered public signal'` to the first command.
Use disposable storage with room for the database and SQLite temporary files.
The separate ten-Business case retains its original 10,000 input per Business
and now expects a 90,000 shortfall for each.

The opt-in benchmark creates a temporary `ARCHIPELAGO_HOME` and removes it on
completion. It uses the actual scheduler, Finder handoff, buyer index,
qualification and acquisition measurements. Commercial enablement and growth
activity are simulated. The ten Business fixtures have configured local
managers and isolated source adapters. Seven source kinds together supply 10,000
distinct relevant organisations per Business, with 1,000 shared across
Businesses, plus alias, replay and unsuitable evidence. The registered
adapter tests separately exercise their scoped source contracts. There is
no live acquisition, contact permission, spending, delivery or payment proof.

The test advances the scheduler's supplied clock without waiting for the
dashboard timer. Its wall time measures local execution only. The separate
3,000-position stress uses the real scheduler and SQLite checkpoints with
synthetic Finder authority and empty source pages. It does not provision
3,000 agents or demonstrate live capacity. The rollover test advances the
system date and checks that only a new relevant organisation earns credit.
The scarcity test exercises an exhausted allowance and an interrupted paid
request that remains under review without redispatch.

## Historical 10,000 target run, 2026-12-19

In the final run, ten Businesses admitted 10,000 relevant matches each.
Each Business met its own target with zero shortfall. The portfolio union was
91,000 distinct organisations against the summed 100,000 target. Its 9,000
shortfall reflects the same 1,000 organisations appearing in all ten
Businesses, with nine repeated counts removed. The unsuitable observations
were excluded from relevant totals and alias replays earned no extra credit.

The scheduler took 150,106 ms of unpaced wall time and 74,851 ms of process CPU
time, or approximately 666 Business matches per second. The worker reached
181 MiB peak RSS during that stage and the database occupied 393 MiB. An
earlier successful admission run took 96,075 ms and 62,988 ms CPU, with 200 MiB
peak RSS. These are local measurements under varying machine load.

The run used 270 synthetic pages, including 70 small evidence pages, and
270 synthetic cents of reserved and reported cost. No actual cost was
incurred. The configured synthetic allowance was 280 pages and 280 cents
across the ten Businesses, leaving 10 pages and 10 cents unused. At four pages
per invocation the 270 pages need 68 invocations, or approximately 34 minutes
at the dashboard cadence before review overhead.

The scarcity fixture observed two relevant organisations in one Business,
leaving a 9,998 shortfall, with no remaining daily pages. Its interrupted
paid request stayed in review and was never redispatched. The separate UTC
test demonstrated that replaying an old organisation does not earn a new
daily credit while a new organisation does.

The 3,000-position stress took 19,818 ms unpaced with peak concurrency four.
The cumulative worker peak reached 310 MiB. With a 30-second interval,
3,000 one-page positions require 750 invocations, approximately 6.25 hours
before review overhead. The unpaced runtime cannot be used as a live forecast.

Local sampling during admission showed SQLite B-tree writes and rollback
journal I/O as material costs. The timed run also included repeated authority
and checkpoint reads. Synthetic cost and source availability do not establish
real provider prices, inventory, permissions or quotas. The benchmark reports
runtime and RSS on each run because they depend on machine and disk load.

## Shared international discovery

[Worldwide discovery results and reproduction](global-discovery.md) cover
four live feeds, 3,000 simulated business profiles, scoped ledger checks
and a separate 100,000-record synthetic shared-index test.

## Yield and source terms check, 1 January 2027

The #384 target variants are 10,000 new, relevant buyers per active Business
per UTC day (the earlier #247 target) and the later 100,000 target used above.
At 3,000 active Businesses, these are 30 million and 300 million
Business-specific first-relevant matches per day. They are target arithmetic,
not an all-active capacity claim. The union of distinct buyers across the
portfolio is measured separately, and repeated observations, permissionable
contacts, contact attempts and paying outcomes are separate measures.

One read-only public sample on 1 January 2027 fetched the bounded source
inventory summarized in [the source terms and inventory note](finder-source-terms-2027-01-01.md).
It normalized 4,143 notices and 2,933 buyer keys across 72 countries. A
separate fixture-only assignment of 3,000 offer/country profiles yielded zero
title candidates and zero first-relevant matches. Replaying the same inventory
changed no result. Ingestion was 528 ms, routing 30 ms, and stored data was
2,068,480 bytes in that run. These values describe one public inventory
snapshot plus synthetic profiles, not future demand or a stable source yield.

At that measured sample yield (0 first-relevant matches in 4,143 notices),
there is no finite evidence-based raw-observation requirement for either daily
target. The ratio is zero, so dividing either target by it is undefined. Do not
present a positive attainable range or extrapolate a source feed from this
sample. The next useful low-cost evidence is a repeat bounded sample on
separate UTC days, with source-specific stable inventory, first-relevant,
qualification, explicit contact permission, source status, quota and
denomination recorded. Any later range must state those observed yields and
limits and keep the target arithmetic separate.

The Manager acquisition view now labels the UTC observation day, reports
source-specific first-relevant/page, qualified and contactable counts when
adapter evidence identifies a source, and marks same-time ambiguous source
ties as unattributed. Source cost remains in cents with currency explicitly
shown as unrecorded because current source scopes do not persist a currency.
Qualification rows from before `adapterId` existed remain unattributed.

## Exact-head correction verification, 1 January 2027

On the #384 correction worktree based on `300eddbf6a12649edbf033de36c32aa67b5395af`,
the missing-`adapterId` regression fixture now returns `qualified: null` and
`contactable: null`, with `sourceQualificationUnknown: 1`. The Manager UI renders
`Unattributed` and an explanatory attribution note. The focused acquisition,
scheduler and commercial-operation suite passed 20 tests across three files
under Node 22. The route fixture passed in Chromium and WebKit and checked the
unattributed copy in both Light and Dark theme visits.

The selected exact-worktree opt-in capacity command was:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH ARCHIPELAGO_CAPACITY_BENCH=1 \
  pnpm exec vitest run src/__tests__/finder-capacity.bench.test.ts \
  -t "admits 100,000|measures ten Businesses|stresses 3,000" \
  --maxWorkers=1 --reporter=verbose
```

The ten-Business case passed. It admitted 10,000 new relevant matches per
Business, a 91,000-buyer portfolio union, and 270 synthetic pages with peak
concurrency four. Scheduler-loop wall time was 152,514 ms, or 656 new relevant
matches per second over the 100,000 Business-specific matches. The Node test
worker reported 77,421 ms process CPU, 165 MiB peak RSS and 514 MiB SQLite
storage after the rollover check. Synthetic spend was 270 cents by fixture
convention. The test duration including measurements and assertions was
176,675 ms. This is a global worker-process resource reading for a synthetic
run; it is not per-source CPU, RSS or database contention evidence.

The separate 3,000-position case passed 3,000 scheduler positions/pages in
46,926 ms, about 64 positions per second, with peak concurrency four and
871 MiB peak Node worker RSS. Its current benchmark output does not measure
process CPU or database size for that case, so those values are unavailable.
The case uses empty synthetic pages and synthetic authority. It is not an
agent-provisioning or live-throughput result.

The selected 100,000-per-Business case did not produce a benchmark record or
Vitest pass/fail line. Its worker remained active after the declared 600,000 ms
test timeout; the command was stopped at about 10 minutes 40 seconds. Process
snapshots during the run showed fluctuating CPU use and RSS between roughly
78 and 143 MiB; these are snapshots, not final process counters or a peak. No
throughput, CPU total, final storage or success result can be claimed for this
case. A separate #386 synthetic soak was running on the same host, so elapsed
times are also subject to shared-host load. The 100,000-per-Business exact-head
gate remains open and needs a separately diagnosed bounded run before this
target is described as load-qualified.

The fixture-only source profile passed separately in 632 ms. Its per-source
latency, pages, first-relevant, qualification, contactability, quota, failure
and synthetic cost fields are source-scoped fixture observations; it reports
no per-source CPU, RSS or database contention. The 3,000-position RSS and the
ten-Business CPU/RSS/storage above are global Node worker-process values.
