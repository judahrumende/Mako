# Payments implementation

- [ ] Feature step 1. Trace the affected subsystem. Current tree includes extensive pre-existing uncommitted project changes. Do not revert or overwrite them.
- [ ] Feature step 2. `architect` for the shape.
- [ ] Feature step 3. Write the throughput checkpoint as four todo items.
  - [ ] Blocking first steps. Confirm the app boundary, auth model, provider approval limits, and secrets available without exposing their values.
  - [ ] Independent workstreams. Complete the owner-only payments design and the isolated wallet/ledger verification path; do not share mutable source files with reviewers.
  - [ ] Shared mutable state. Keep agent config, financial ledger, wallet credentials, invoice state, and provider events separately owned. Make reservations transactional and provider effects idempotent.
  - [ ] Smallest safe decomposition. Add receive-only and sandbox foundation first; do not enable production bank flows, autonomous sends, or cards without actual provider approval, owner login, and independent verification.
- [ ] Feature step 4. Delegate code-writing to a subagent using your configured feature model (default in poteto-mode's Models section) with a specific scope.
  - [ ] Audit payment architecture (read-only output): session ses_dc50e653effezhzae4jryslZFo.
  - [ ] Review payments UX (read-only output): session ses_dc50e469fffeA23Ku4EtwnGhNJ.
- [ ] Feature step 5. Verify on the matching surface.
- [ ] Feature step 6. Rebase into small, ordered commits. Stack follow-ups. Do not commit pre-existing user changes.
- [ ] Feature step 7. If the design is contested, `interrogate` before shipping.
- [ ] Feature step 8. Run `Opening a PR`.
- [ ] Swarm Phase A. Frame.
- [ ] Swarm Phase B. Fan out.
- [ ] Swarm Phase C. Aggregate.
- [ ] Swarm Phase D. Report.

## Execution note

The dashboard is loopback-only and has no authenticated cloud session. The attached surface specification keeps funding API calls out of the dashboard demo. The current repository has no implemented payments provider credentials or approved Bridge/Privy/Stripe accounts. A provider cannot open accounts, pass identity verification, accept terms, authorize bank access, or approve real spending on behalf of the owner. Do not label a local fixture or placeholder as a live banking connection.

## Verification

- [ ] Typecheck and tests pass on the current working tree.
- [ ] Existing standalone paid-report and fleet fixtures pass.
- [ ] Drive the payments setup in an isolated dashboard fixture, and confirm that no provider calls or real-looking finance records occur without explicit credentials.
- [ ] Run `graphify update .` after source changes.
- [ ] Independent review completed. `BLOCKED: independent review` until a reviewer inspects the final implementation.
