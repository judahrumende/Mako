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

Contact status is a separate field. A qualified buyer with unknown or denied
contact has no permission to receive a message. The existing communication
mandate, suppression and ownership checks remain necessary at execution.
Ranking makes no model calls. Existing Finder funding and pause checks remain
in force for new handoffs, and saved evidence remains readable when allowance
is exhausted.
