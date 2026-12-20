# International procurement discovery

The four international feeds share one public SQLite index under
`ARCHIPELAGO_HOME/shared-discovery.db`. They use no paid search API.
The [World Bank](world-bank-feed.md), [European TED](europe-feed.md),
[Colombian SECOP II](americas-feed.md) and [CanadaBuys](canada-feed.md)
notes document the publishers, cutoffs and identity limitations. These
are bounded samples. Published requests can be withdrawn or amended
before the next refresh. Neither titles nor buyer names prove eligibility.

## Configure the fleet

By default each active funded team researches the fleet's approved service
catalogue worldwide. Method and plan numbers do not establish a narrower
service assignment. Use an explicit mapping to specialise a team's research.
Open demand experiments resolve only their assigned approved service.
A mapping alone never activates a Finder. To override automatic routing, create a private
`global-discovery.json` in the same fleet home as the dashboard. This example enables one approved service worldwide, overrides
the service and countries for one Business and excludes another.

```json
{
  "*": {"offers":["feedback-analysis"],"countries":["*"]},
  "replace-with-business-id": {"offers":["csv-cleanup"],"countries":["CA","CO"]},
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
Portuguese and German phrases. It cannot interpret all languages. Survey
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
export MAKO_GLOBAL_SAMPLE="$(mktemp -d)"
node --import tsx --input-type=module <<'JS'
import {writeFileSync} from "node:fs";
import {globalFetchers} from "./src/commerce/global-refresh.ts";
for(const [feed,read] of Object.entries(globalFetchers)){
  const notices=await read(AbortSignal.timeout(90000));
  writeFileSync(process.env.MAKO_GLOBAL_SAMPLE+"/mako-"+feed+".json",JSON.stringify(notices),{mode:0o600});
}
JS
node --import tsx scripts/bench-global-discovery.mjs "$MAKO_GLOBAL_SAMPLE"
pnpm exec vitest run src/__tests__/discovery-bulk.test.ts
```

## Results on 20 December 2026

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
