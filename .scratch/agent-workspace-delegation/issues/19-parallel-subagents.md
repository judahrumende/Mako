# 19: Parallel subagents

**What to build:** Allow a parent agent to spawn multiple independent Subagents that execute simultaneously within the parent job and its approved limits.

**Blocked by:** 17: Real subagent spawning.

**Status:** resolved

- [x] A parent can initiate multiple independent Subagent tasks under one active top-level job.
- [x] At least two authorized Subagents can execute simultaneously, with independent actual states and results visible in the parent Conversation.
- [x] The parent can receive each result as it completes without serializing unrelated work or blocking the child execution resource.
- [x] Concurrent Subagents retain separate task identities, messages, activity, and file provenance. Concurrent output operations do not lose unrelated recorded results.
- [x] All children inherit parent authorization and share the parent's financial and execution limits. Their concurrent reservations cannot collectively exceed the available budget.
- [x] When execution capacity or authorization is exhausted, additional tasks remain queued or blocked with an accurate reason.
- [x] A failure or interruption in one Subagent does not fabricate success or duplicate the work of another. Parent progress and remaining work reflect the actual outcomes.
- [x] Preserve one active top-level job per permanent agent and independent Business accounting.
- [x] Use delayed provider fixtures to demonstrate actual overlapping child execution, parent result collection, simultaneous spending enforcement, and recovery of recorded activity.

## Comments

Integrated in `abf1964`. Two active children per parent share atomic cost and token reservations. The combined 29-test provider and subagent regression run passed. The browser fixture verified completion of one child during sibling work, live cards and recovery.

`caf85e1` adds background spawning and independent outcome collection. The parent can consume the next completed child or a specific child while another remains active. Eight additional fixture cases verify overlap, limits, conflicting output, interruption and recovery.
