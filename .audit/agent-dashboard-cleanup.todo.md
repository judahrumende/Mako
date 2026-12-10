# Agent dashboard cleanup

- [x] Trace the dashboard, workspace, credential and payment settings.
- [x] Architect the shape. Reuse Home's masthead and lead grid; use the existing workspace browser as the lead content. A separate decorative scene or a duplicate settings screen would add steps.
- [x] Blocking first steps. Confirm which provider keys are managed and which payment setting exists.
- [x] Independent workstreams. The visible layout and atomic address save meet at the existing operation API.
- [x] Shared mutable state. Use the same lock for agent configuration saves; existing invoice terms stay pinned.
- [x] Smallest safe decomposition. Keep one page, one settings dialog, and one config field.
- [ ] Delegate code-writing. skip: the active dashboard files and runtime are local uncommitted work, absent from an isolated HEAD checkout.
- [x] Verify on the matching surface. Desktop and mobile show the workspace and centered empty states; the payment setup saves and restores the full address.
- [ ] Rebase into small, ordered commits. skip: unrelated edits are present and no commit was requested.
- [ ] If the design is contested, interrogate before shipping. skip: the user specified Home's layout and left the workspace visual open.
- [ ] Run Opening a PR. skip: local dashboard change.
