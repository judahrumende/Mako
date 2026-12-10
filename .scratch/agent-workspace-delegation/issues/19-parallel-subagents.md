# 19: Parallel subagents

**What to build:** Allow a parent agent to spawn multiple independent Subagents that execute simultaneously within the parent job and its approved limits.

**Blocked by:** 17: Real subagent spawning.

**Status:** ready-for-agent

- [ ] A parent can initiate multiple independent Subagent tasks under one active top-level job.
- [ ] At least two authorized Subagents can execute simultaneously, with independent actual states and results visible in the parent Conversation.
- [ ] The parent can receive each result as it completes without serializing unrelated work or blocking the child execution resource.
- [ ] Concurrent Subagents retain separate task identities, messages, activity, and file provenance. Concurrent output operations do not lose unrelated recorded results.
- [ ] All children inherit parent authorization and share the parent's financial and execution limits. Their concurrent reservations cannot collectively exceed the available budget.
- [ ] When execution capacity or authorization is exhausted, additional tasks remain queued or blocked with an accurate reason.
- [ ] A failure or interruption in one Subagent does not fabricate success or duplicate the work of another. Parent progress and remaining work reflect the actual outcomes.
- [ ] Preserve one active top-level job per permanent agent and independent Business accounting.
- [ ] Use delayed provider fixtures to demonstrate actual overlapping child execution, parent result collection, simultaneous spending enforcement, and recovery of recorded activity.
