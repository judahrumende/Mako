# CanadaBuys open tender notices

Public Services and Procurement Canada publishes the
[open tender CSV](https://canadabuys.canada.ca/opendata/pub/openTenderNotice-ouvertAvisAppelOffres.csv).
The [open government catalogue](https://open.canada.ca/data/en/dataset/6abd20d4-7a1c-4b38-baa2-9525d0bb2fd2)
and [supporting documentation](https://donnees-data.tpsgc-pwgsc.gc.ca/ba2/ac-cb/soutien-support-eng.html)
describe the dataset and the fixed UTC-05:00 closing time. Consult the
[Open Government Licence Canada](https://open.canada.ca/en/open-government-licence-canada)
for attribution and reuse.

The published CSV includes contact columns. The adapter discards them and
retains only the title, reference, contracting entity, dates and verified
notice link. It accepts the observed MERX and Ariba notice URL formats.
It limits downloads to 16 MiB and 30 seconds, and accepts at most 5,000 records.
It rejects closed notices and deadlines in the past. A contracting entity
name is hashed into a stable source-specific key. Names can change or refer
to different branches, so this key requires identity review before merging
with other sources.

A notice can be an invitation to qualify, a standing offer or a request for
information. Check the underlying notice for eligibility and offer fit.
The source does not authorize contact or bids. Publication and cancellation
may lag across systems. Links can point to a supplier portal that requires
separate access.

On 20 December 2026, the live file contained 952 rows. The adapter accepted
401 notices with supported links and future deadlines across 14 distinct
contracting-entity names. The file contained rows without supported English
links and these were omitted. Counts change with the source. No bids or
messages were sent.

Run the focused tests with Node 22 using

```sh
pnpm exec vitest run src/__tests__/canada-feed.test.ts
```
