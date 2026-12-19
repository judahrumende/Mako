# Service proposals

Sales creates a draft for the assigned service and Business. Settings → Commercial
operations → Services and orders → Proposal capacity and revisions records
the Owner's measured per-order minutes, all-in hourly labour cost, other
per-order costs, dedicated available minutes, minimum turnaround and review
expiry. Record the evidence for these inputs. The viable floor is the rounded-up
labour cost plus other cost, with GST added when the seller is registered for
taxable sales. These values are owner-supplied planning evidence and do not
establish actual profit. The catalogue price is the maximum permitted offer.

A draft can be revised within the approved scope, timing and viable floor.
Unsupported claims, additional commitments and below-floor prices are recorded
for review. A new revision contains the exact buyer-facing scope, input,
exclusions, delivery conditions, seller, price, currency, validity and
acceptance line. The buyer can inspect this in the email and accept by copying
the first line exactly. Owner approval of the exact message remains required.
Standing communication authority, when configured for this Business and
mailbox, uses the communication effect ledger and rechecks the revision,
permission, channel, costs and capacity before dispatch. Unconfirmed delivery
is reconciled using the original effect identity.

Outstanding offers and undelivered orders consume the service's dedicated
capacity. Changes to the capacity review invalidate existing proposals. A new
sent or uncertain offer supersedes the earlier offer. Acceptance records the
exact revision and buyer reply once, alongside the service invoice. A replay
with different input is rejected. The Manager's Business view and Services
and orders show the accepted handoff.

`acceptedProposalFor(reference)` in `src/commerce/service-proposals.ts` returns
the durable accepted reference, reply ID, time and proposal, including seller,
recipient, AUD price, scope, input requirements, exclusions, turnaround,
capacity review and exact acceptance. The service order stores the approved
input fingerprint. Legacy orders without a proposal snapshot remain visible
and retain their existing invoice and settlement checks.

The current service invoice and bank settlement path supports AUD. USD needs
a separately approved USD price and cost assessment, currency-specific tax
treatment and a USD settlement adapter that matches the original currency.
No exchange rate is inferred. Extend the proposal snapshot and order
settlement contract together when that path is available.
