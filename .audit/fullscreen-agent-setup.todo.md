# Full-screen agent setup

- [x] Trace the affected subsystem and sketch the shape.
- [x] Blocking first steps: capture current setup and find a supported Node runtime.
- [x] Independent workstreams: provider ordering and wizard can be verified separately.
- [x] Shared mutable state: the configuration owns provider order; the browser owns only the current step and form fields.
- [x] Smallest safe decomposition: keep the native dialog and ordered provider list. A new route would need draft persistence or navigation recovery; separate provider adapters would duplicate failover logic.
- [x] Implement provider order and full-screen wizard in the existing working snapshot.
- [x] Verify database persistence, fallback behavior, keyboard and mobile flows. All 601 tests pass under Node 22. Browser verification saved an agent with test credentials in an isolated fleet and opened its detail page.
- [ ] Rebase and open PR. skip: the user requested local implementation and the shared working tree has pre-existing changes.
- [ ] Interrogate contested design. skip: owner approved the direction.

Product: Set up a local agent and choose its credentials.
Character: Calm, exact, warm.
World: Archipelago's pale harbor colors and original cloud-and-mascot sky.
Moment: Full-height artwork beside one question.
Signature: The harbor mark and a quiet numbered step.
