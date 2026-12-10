# Chief of Staff implementation

- [x] Frame the outcome and trace the existing job, provider, sales, profile, and approval paths.
- [x] Design the workflow and data shape before implementation.
- [x] Blocking first steps: keep the supervised draft execution and approval gates; define durable IDs and public activity labels.
- [x] Independent workstreams: isolate the Chief UI implementation in its own worktree while the parent owns data and routing.
- [x] Shared mutable state: use the existing worker lock, separate Chief chat job IDs, and serialize approved worker creation.
- [x] Smallest safe decomposition: one frontend delegate and one backend owner, then reconcile the contract.
- [x] Implement truthful activity, durable conversations, profile, live UI, source previews, background work and existing approval links.
- [x] Independent review and correction: full-size messages, telemetry isolation, stale status, atomic profile, worker provenance, duplicate approval, missing source snippets.
- [x] Verify the real artifact with Node 22 typecheck, 657 Vitest tests, Chrome and WebKit audits, screenshot inspection, and source/stream fixtures.
- [x] Update the handoff, design documentation, project verification map, and knowledge graph.
- [ ] Pre-change timing benchmark and comparative performance targets: skip; no pre-change baseline was captured and no measured performance claim is made.
- [ ] General on-demand browsing: skip; existing approved business discovery supplies the implemented source previews.
- [ ] PR creation and merge: skip; the user requested working-tree implementation, and the current upstream checkout has extensive existing uncommitted work.
