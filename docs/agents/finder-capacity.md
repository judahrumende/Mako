# Finder capacity evidence

Run from the repository root with Node 22 and the installed dependencies.

```sh
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
ARCHIPELAGO_CAPACITY_BENCH=1 pnpm exec vitest run src/__tests__/finder-capacity.bench.test.ts --minWorkers=1 --maxWorkers=1 --reporter=verbose
pnpm exec vitest run src/__tests__/discovery-{scheduler,signals,inbound,requests,directory,tenders,marketplace,referrals}.test.ts src/__tests__/customer-finder.test.ts src/__tests__/acquisition-measures.test.ts --minWorkers=1 --maxWorkers=1
```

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
