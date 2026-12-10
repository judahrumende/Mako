# 17: Real subagent spawning

**What to build:** Let the Chief of Staff and Workers spawn temporary Subagents for specialized tasks. Give the owner OpenCode-inspired activity cards with actual model and provider information and a persistent, inspectable transcript.

**Blocked by:** 02: Parallel worker execution; 07: Live file creation.

**Status:** ready-for-agent

- [ ] Both the Chief of Staff and a Worker can spawn a real temporary Subagent within authorized conversation work.
- [ ] A Subagent receives its exact assigned task and context under its parent's permissions, relevant capabilities, and applicable spending limits.
- [ ] The parent can wait for the Subagent without preventing its execution. The actual result or failure returns to the parent.
- [ ] The conversation renders an OpenCode-inspired Subagent activity card with task title, real execution status, and the actual provider logo and model name beneath the task.
- [ ] Opening or expanding the card exposes the real instructions, messages, operation activity, outcomes, blockers, and associated workspace files.
- [ ] Subagent work and relevant output files belong to the parent work. Subagent costs are accounted against the parent's limits and usage.
- [ ] A Subagent does not appear as a permanent Worker, independent Business, or separate earnings account. It cannot access peer Worker context or spawn further generations of Subagents.
- [ ] Subagent history and recorded results remain available after completion or reload.
- [ ] The design follows the existing Archipelago tokens, typography, status presentation, and responsive behavior.
- [ ] Verify actual spawned execution by both kinds of parent, correct received instructions, actual provider and model display, parent result return, file access, accounting, failure, and reload persistence.
