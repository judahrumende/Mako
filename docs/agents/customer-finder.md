# Customer Finder

An operating Team receives one durable, deterministic Customer Finder identity
per stable Business ID. It reports to the confirmed funded Manager. The
identity uses the existing role manifest shape and has no provider credentials,
agent tools or independent spending authority. Trial proposals and unfunded
Teams do not create paid agents. The scheduler reconciles identities after
Business reconciliation. The Owner can pause or replace a Finder in Commercial
reviews. A replacement retains Business-scoped evidence and invalidates old
identity leases. A paused fleet, inactive mandate, missing Manager or unavailable
funding blocks new handoffs.

Source adapters call `finderAssignment(businessId)` and require an active
assignment before calling `handoffProspects(businessId, finderId, prospects)`.
A batch accepts up to 500 records with stable identity, source, observation time,
fit, need and a separate contact decision. Source adapters must independently
verify provenance, permitted use and contact decisions before handoff. These
fields do not authorize communication. Replays preserve one current record per
Business and identity, with dated source events retained. A newer observation
updates the current record. Store source checkpoints and suppressions by
Business and source identity so replacement does not reset them.

The owning Manager can page through `managerProspects(businessId, managerId,
offset)`. The commercial review receives a bounded snapshot of the latest
handoffs as untrusted evidence. Neither interface grants sending, negotiation,
purchasing, publication or peer access. The Owner can inspect handoffs in the
Commercial reviews panel. Source execution, capacity and independent contact
authority remain separate responsibilities.

## Qualification and buying windows

The registered request adapters supply the offer ID, source kind, supported
fit and any observed deadline. Unstructured or unverified evidence remains
on watch. `qualifyProspect` in `src/commerce/prospect-qualification.ts`
assigns deterministic ordinal priorities using source, fit, deadline and
observation age. Requests and inbound enquiries can qualify within 30 days.
A directory or signal alone cannot qualify. Withdrawn, unsuitable, expired
and no-longer-approved requests cannot qualify. Scores do not estimate a
purchase probability.

`managerQualifications(businessId, managerId, offset, now, offerId?)` in
`customer-finder.ts` returns up to 100 ranked buyers with their strongest
current evidence, first-seen time, discovery disposition and qualification
reasons. The same buyer can have several retained source windows. A new
credible window can raise their priority while the portfolio identity index
retains the original first-seen count. Replays preserve the original record.
The optional offer ID restricts supported fit to that offer. Paging uses a
stable score, observation time and buyer ID order for a fixed snapshot.
A current watch entry wins a zero-score tie against rejected or expired
evidence. Source references break ties within one buyer. The direct
`managerQualificationById` read applies the same selection before returning
one buyer. The Manager research brief still orders its own sample by research
priority.

`managerProspectHistory(businessId, managerId, offset, now)` returns at most
100 handoffs in reverse admission order, followed by legacy handoffs that
lack an event. Each row retains its original observation time, need,
`observedDeadline` and `observedPermission`. The current source disposition,
deadline and qualification reflect the latest authoritative evidence.
`buyerDisposition` describes discovery, repeat or renewal separately.
Superseded observations stay in history. A revoked grant or unavailable
registered source cannot qualify the old handoff. Current restrictions and
portfolio suppression apply to historical reads too. A permission field
describes source use only.

Contact status is a separate field. A qualified buyer with unknown or denied
contact has no permission to receive a message. The existing communication
mandate, suppression and ownership checks remain necessary at execution.
Ranking makes no model calls. Existing Finder funding and pause checks remain
in force for new handoffs, and saved evidence remains readable when allowance
is exhausted.

## Automatic research workflow

Every funded operating Business uses Lead Finder ranking through the existing
commercial scheduler and Manager review. No extra model credential or skill
installation is required for that logic. The target is 100,000 first-relevant
organisations per Business per UTC day. A Business only earns credit when
supported evidence links an organisation to an offer. First-seen dates survive
replay, pause and replacement. Portfolio totals deduplicate across Businesses.

The Manager review applies 40% fit, 40% dated signal and 20% reachability
before paging. The top 100 form a provisional profile. Up to four priorities
fit in the bounded job context. The qualification API retains its own ordering.
Where available, up to 20 recent accepted proposal references are checked
against scoped trials, buyer keys and verified net receipts. Top and bottom
quarters are shown separately by currency when there are at least four buyers.
This evidence cannot establish profit or retention by itself. Unknown or
unavailable sales evidence stays separate from research.

[Sellbird setup](sellbird-discovery.md) enables the registered read-only MCP
source for a Business. The default registry also includes existing enquiries,
requests, directories, tenders, marketplaces, referrals and public signals.
A missing source supplies no rows. The integrated workflow uses native Mako
code for ranking and matching. The optional research tools described in the
[skill](../../.agents/skills/mako-customer-finder/SKILL.md) are not installed
as external services by this change.

### Bulk signal intake

Use the local command below only for an approved file of buyer-owned public
evidence. Use the same ARCHIPELAGO_HOME as the active local server. Each line
is one JSON object. This synthetic schema example has an illustrative timestamp.
Use the actual observation time in milliseconds and real source details.

```json
{"businessId":"BUSINESS_ID","signalId":"article-1","organization":"Example","sourceUrl":"https://example.test/news","buyerUrl":"https://example.test/","serviceId":"csv-cleanup","observedAt":1797000000000,"status":"current","text":"Example reports CSV cleanup problems from duplicate rows.","problemEvidence":"Example reports CSV cleanup problems from duplicate rows."}
```

```sh
node --import tsx scripts/import-finder-signals.mjs BUSINESS_ID /path/to/reviewed.jsonl "research permission evidence" "source attribution" --confirm-research
```

Each transaction handles up to 500 rows. If interrupted, rerun the unchanged
file. Earlier committed observations are recognised on replay. For a withdrawal
use the same source, signal ID, buyer and service with a later verified
observation and status `withdrawn`. The active scheduler reads new pages
automatically. It keeps the last processed sequence across days and appends,
and rechecks older evidence when the service mandate changes. Public signals
remain on watch with unknown contact authority.

### Public research sources

[Open discovery](open-discovery.md) describes the Australian register and
UK procurement bindings. They supply unverified candidates to the same
Finder. See [capacity evidence](finder-capacity.md) for the difference
between scheduler receipts and first-relevant buyers.

[Worldwide procurement](global-discovery.md) uses parallel title matching
and a shared public database. The daily metric still requires independent
support for offer fit and first-seen buyer identity.
