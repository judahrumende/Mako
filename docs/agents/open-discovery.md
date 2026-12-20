# Public Customer Finder sources

All three adapters are registered in the default discovery registry. Configure
the dashboard process with a JSON map of operating Business IDs. A missing
binding grants no scope. For example, replace the ID and use an approved
service from the current mandate.

```sh
export ARCHIPELAGO_OPEN_DISCOVERY='{"actual-business-id":{"asic":"LOGISTICS","uk":["csv-cleanup"]}}'
python3 scripts/refresh-asic-register.py --limit 100000
```

Run the refresh with the same ARCHIPELAGO_HOME as the dashboard, then start
the dashboard with the binding in its environment. The default directory is
~/.archipelago. Omit either key to disable that source for a Business. The
scheduler requires an active authorised Finder and enabled commercial work.
Removing the setting takes effect on restart. Existing evidence is retained.

## Australian company research

The refresh streams [ASIC Companies](https://data.gov.au/data/dataset/asic-companies)
from data.gov.au, selects current names of registered companies and retains
the first requested number of distinct ACNs (1 through 500,000). This is a
sample in publication order. It can miss whole sectors. Source credit goes
to the Australian Securities and Investments Commission under
[CC BY 3.0 AU](https://creativecommons.org/licenses/by/3.0/au/).
The local extract keeps only ACN, name and snapshot metadata. It replaces
asic-research.db atomically after a successful import. Rerun after a new
publication. Snapshots over 30 days old are rejected.

The filter is a case-insensitive ASCII name substring. A wildcard (*) selects
the entire extract for capacity testing. Avoid broad bindings on a working
fleet because each matched observation uses durable Business storage.
A changed snapshot or filter restarts the cursor. A registered company is
only a research candidate and supplies no evidence of need or permission.
Do not count a refreshed ACN as a newly discovered buyer.

## UK opportunities

Both [UK procurement feeds](open-procurement.md) share a bounded public
response per feed within a dashboard process for one hour. Failed reads have
a one-minute cooldown. Each Business applies its own approved offer list.
Only matching active titles enter research. The first successful page ends
the daily scan. The source does not download tender documents, submit bids
or authorise contact. Inspect the notice and verify identity, fit, eligibility
and deadline independently before action.

## Reproduce the real-data processing checks

Use Node 22 and disposable storage. The first test uses the actual Finder
ledger for one test Business. The second assigns each of 3,000 simulated
positions one page from the same 200 pages, rotating through them 15 times.
It replaces the downstream handoff with a receipt table. Results depend on
local resources. Both tests simulate commercial authority.

```sh
sample=$(mktemp -d)
ARCHIPELAGO_HOME="$sample" python3 scripts/refresh-asic-register.py
export ARCHIPELAGO_ASIC_SAMPLE="$sample/asic-research.db"
ARCHIPELAGO_ASIC_BENCH=1 pnpm exec vitest run src/__tests__/finder-capacity.bench.test.ts -t 'public Australian register' --minWorkers=1 --maxWorkers=1
ARCHIPELAGO_FLEET_BENCH=1 pnpm exec vitest run src/__tests__/finder-fleet-throughput.bench.test.ts --minWorkers=1 --maxWorkers=1
rm "$sample/asic-research.db" && rmdir "$sample"
unset ARCHIPELAGO_ASIC_SAMPLE
```
