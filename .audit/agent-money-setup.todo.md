# Agent money setup

- [x] Trace the affected subsystem.
- [x] Architect the shape. An optional public `reportPayee` belongs in agent config; the payment ledger stays the authority for existing invoices. A separate wallet or budget balance in the database would imply custody and duplicate provider billing.
- [x] Blocking first steps. Trace creation, validation, invoice issuance, and agent detail before editing.
- [x] Independent workstreams. Link provider billing and guide payment setup in the wizard; validate and persist the public address in the runtime.
- [x] Shared mutable state. The wizard writes agent config at creation; existing invoice terms remain frozen.
- [x] Smallest safe decomposition. One owner makes the coordinated change against the dirty checkout.
- [ ] Delegate code-writing. skip: target setup and report code includes uncommitted work that an isolated HEAD worktree does not contain.
- [x] Verify on the matching surface. Desktop and mobile creation, optional address, saved Money section, and simulated Base payment passed.
- [ ] Rebase into small, ordered commits. skip: preserve the user's existing working tree and leave the work local.
- [ ] If the design is contested, interrogate before shipping. skip: onboarding extends the existing dashboard and payment rails.
- [ ] Run Opening a PR. skip: the user asked for the local setup flow.
