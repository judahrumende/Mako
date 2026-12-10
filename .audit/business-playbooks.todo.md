# Business playbooks

- [x] Read the Principles section of poteto-mode.
- [x] Frame: use the dashboard proposal flow to pick an eligible, costed method; persist its plan; teach a successor from approved lessons without sharing private worker data.
- [x] Design: proposal parsing and ranking stay pure; server review joins provider usage and only the same-method lesson summaries; owner approval is fingerprinted and checked again at creation.
- [x] Verify the baseline and source evidence. Focused pre-change tests passed under Node 22; research inputs are `.audit/agent-revenue-growth-plan.md` and `.audit/business-skills-catalog.md`.
- [x] Build and verify the research-backed catalog and selection policy. 23 catalog entries cover 3 plans for methods 1–3 and one for methods 4–17; selected candidates must pass freshness, evidence, margin, and exposure gates.
- [x] Build and verify worker assignment and workflow learning. Persisted assignment pins the selected procedure and caps lifetime and daily inference spend; successors receive only selected lesson summaries.
- [x] Drive the local dashboard and worker using disposable state. Browser test reviews and creates an idle successor through the setup wizard; verifies no queued job, cap persistence, stale approval rejection, and no private canary or worker identifier in the review.
- [x] Keep the TSV decision trail and review what remains unproven. The reusable notes remain owner-selected suggestions, not independently verified outcomes; playbook economics are forecasts, not revenue evidence.
- [ ] BLOCKED: independent correctness/security review. The comment review removed three redundant comments but did not audit behavior; do not treat it as a feature audit.
- [x] Run the design detector and refresh graphify. Detector fell back to regex mode because parser modules are unavailable; it reported existing dashboard-wide warnings, not a clean contrast/layout evaluation.
- [x] Preserve other work. The checkout contains extensive unrelated untracked and modified files; no cleanup, reset, or commit was performed.

Arena: frame, fan out, cross-judge, pick, graft, verify. Candidates own separate scratch output paths. Runtime and catalog can proceed independently after their schema is agreed; serialize writes at the assignment and approval boundary. No publication or PR requested.
