# GLM 5.3 Flash cutover

- [x] Read the Poteto Principles section.
- [x] Phase A: Frame. Verify an empty fleet can save its first Chief of Staff with one password field, without running inference. Existing agents must retain their history and jobs. The worker must only send paid GLM 5.3 Flash requests to OpenRouter.
- [x] Phase B: Design the workflow. Compare adding another provider to the old chain with replacing the chain. Choose replacement: one OpenRouter credential and one client, retaining a singleton provider list on existing dashboard responses. Normalize saved chains at read time and keep legacy keys unused. Prefer Relace for uncached interactive tokens; record cache economics and skip asynchronous batches for sequential tool calls.
- [x] Phase C: Run the loop. Implement and check credential storage and worker routing, then dashboard setup and migration, then verification and documentation.
- [x] Phase D: Keep the audit trail.
- [x] Phase E: Verify the real dashboard, worker, and historical configuration paths.
- [ ] Live paid inference. Skip: no paid OpenRouter key was supplied for this run.
