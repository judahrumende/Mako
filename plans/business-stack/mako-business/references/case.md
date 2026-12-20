# One record per business outcome

Use the existing case or job when available. This template is a proposed handoff format for private analysis. It does not establish a new persistence API.

| Field | What belongs here |
|---|---|
| Scope | Business ID, Manager, mandate revision, offer revision, source account |
| Case | Stable subject ID, existing case ID, current revision, initiating event and timestamp |
| Decision | One question, lead role, helper question, deadline and timezone |
| Evidence | Source ID, event time, observation time, expiry, exact permitted excerpt or checksum |
| Conflict | Two incompatible records, owner of truth, resolution test and temporary hold |
| Authority | Permitted action, audience, channel, current approval reference and restrictions |
| Cost | Currency, maximum incremental exposure, existing reservation, remaining allowance and unknown charges |
| Effect | Stable operation ID, exact destination, payload digest, attempt state and service receipt |
| Outcome | Verified stages, unresolved stages, amount if known, next event and owner |
| Learning | Hypothesis, comparison cohort, result, proposed change and condition for reversal |

## Example of a recoverable handoff

Synthetic case B7 / order 42. The customer reports a damaged second parcel. The carrier confirms only the first delivery. A marketplace notification says an adjustment was initiated. The settlement ledger is unavailable.

- Care owns the existing thread. Keep the reply in draft and suppress promotional follow-up.
- Delivery checks the second tracking reference and the exact item. It cannot mark both parcels delivered from one scan.
- Money holds the reminder and checks the adjustment against the ledger when available. Leave the refund status unknown.
- The Manager asks the owner only if a proposed remedy exceeds the approved policy. A fresh tracking event or ledger result wakes the case.
- After restart, look up the original case and any attempted remedy. Keep the first receipt and do not create a second replacement.

An appropriate private summary is "The buyer reported damage to parcel two. We have proof for parcel one only. The refund is unconfirmed. Care owns the reply. Delivery is waiting for the second tracking record."

## Recovery rules

Before dispatch check current authority, destination, exact content, scope, pause state, available funds and the underlying source version. If the request never left the system, re-evaluate eligibility. If it might have left, use the original provider and operation ID to reconcile. If the outcome remains uncertain, stop that effect and escalate. Do not route around an unavailable provider. Independent private analysis may continue under its existing scope.
