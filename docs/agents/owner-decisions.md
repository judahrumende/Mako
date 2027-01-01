# Owner decision projection evidence

Issue #374 asks for a cross-domain Owner decision view. A projection must group only records whose domain exposes the same cause and scope. It must keep source lineage and existing action links, and it must label any field the source does not establish as unavailable rather than infer it.

## Implemented in this candidate

The funding review read model exposes the funding-gap cause and the same obligation fields used by its persisted decision key: Owner, Business, beneficiary and commitment. The candidate adds a stable projection ID from that cause and scope, retains the exact Business, beneficiary and commitment references, and carries forward the source's verified timestamp, shortfall, existing Owner review link and recorded recovery reason. The funding detail page shows these facts, states that reservation details are not in the record, and keeps its existing controls and authority checks.

The generic projection helper groups only explicit cause/scope matches, deduplicates refreshes by source ID, unions affected references, and rejects non-local action destinations. The tracked `src/dashboard/workspace-notifications.ts` already persists notification history through restart and generation-specific review notices. This candidate does not replace that history or alter its read/dismiss behavior.

## Evidence not exposed by current main domain reads

The current Inbox reads do not consistently expose a shared cause and scope across provider usage, mail, receipts, consent, supported scope, deadlines and revoked connectors. They also do not consistently provide reservation state, exact current authority, reconciliation attempts, required evidence, or complete Job/order/Business/effect lineage. These records remain source-scoped; this candidate does not merge them or invent an explanation.

The primary checkout contains an unpublished `owner-exceptions.ts` helper and notification-related work with wider dependencies. Those files were inspected read-only and were not copied or edited. The helper's identity pattern is not independently sufficient to establish cause, scope or lineage for the records above. No small dependency from that work can be ported as a substitute for the missing domain facts.

## Remaining acceptance criteria

This funding slice does not complete the cross-domain issue. It does not classify or merge the seven named provider/mail/receipt/consent/scope/deadline/revocation cases, prove unrelated eligible work proceeds for each such hold, or verify the full Inbox/Home/Job flow in both themes and Chromium/WebKit. Those require source-level read contracts that expose verified cause, scope, lineage and permitted next action without weakening existing holds or authority checks.
