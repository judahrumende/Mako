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
