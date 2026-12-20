# Scoped commercial communication

The Sales scheduler processes authenticated business inbox messages under the
existing Sales lease. A saved Business ID, seller mailbox and offer ID must
match a current standing communication revision. The Owner separately records
the jurisdiction, lawful basis, provider rules and review expiry for that
revision in Sales. This review cannot establish recipient permission.

A new enquiry names a saved Business with an exact `[Brand]` subject prefix.
An existing conversation can also be resolved from its sent-message record.
Conflicting names, participants or Business assignments require review.
Responses are limited to explicit questions about the listed price or inputs,
a verified built-in sample, a fixed-price response to a simple objection, and
a follow-up explicitly requested for a date within 30 days. The scheduler
refreshes the complete original thread before dispatch. The buyer's latest
message must still support the exact response. Unsupported promises, terms,
discounts and ambiguous requests go to the Sales review surface.

## Shared effects

`src/commerce/communication-effects.ts` exposes `queueCommunicationEffect`,
`supersedeCommunicationEffect`, `dispatchCommunicationEffect`,
`reconcileCommunicationEffect` and `communicationEffects`. The spec carries
the Business, seller, offer, recipient, mailbox, original thread and reply
identity, logical slot, message class, exact subject and body. A trusted
server-side resolver must read current authoritative records. The ledger
calculates counts and pins the mandate revision under an immediate Sales
transaction. Dispatch requires the Sales lease and rechecks the resolver and
mandate before claiming the effect. An uncertain claim stays unconfirmed until
the original mailbox confirms the exact effect identity and content. A timeout
never authorizes a resend.

For #278, use the same ledger with a first-contact resolver and a stable slot
for the qualified prospect. Read the current permission and Business
assignment, seller, offer and approved content, shared opt-outs, budget,
provider allowance and `channelEligibility` from
`communication-channel.ts`. A public address does not establish permission.
Call `supersedeCommunicationEffect` when editing or withdrawing a draft,
including when the replacement is ineligible. Use the original effect ID as
the provider's message label and reconcile through the original mailbox.

For #259, keep proposed terms and acceptance revisions in the proposal domain.
Use the ledger for permitted delivery of a proposal only after its resolver
checks the exact current revision, floor, capacity and approved scope. The
inbound responder cannot authorize new terms or accept a buyer's order.

The isolated tests use disposable SQLite homes and a deterministic mailbox
adapter. They do not prove live provider delivery, legal compliance in a
particular jurisdiction, or actual settlement.
