# 17: Real subagent spawning

**What to build:** Let the Chief of Staff and Workers spawn temporary Subagents for specialized tasks. Give the owner OpenCode-inspired activity cards with actual model and provider information and a persistent, inspectable transcript.

**Blocked by:** 02: Parallel worker execution; 07: Live file creation.

**Status:** resolved

- [x] Both the Chief of Staff and a Worker can spawn a real temporary Subagent within authorized conversation work.
- [x] A Subagent receives its exact assigned task and context under its parent's permissions, relevant capabilities, and applicable spending limits.
- [x] The parent can wait for the Subagent without preventing its execution. The actual result or failure returns to the parent.
- [x] The conversation renders an OpenCode-inspired Subagent activity card with task title, real execution status, and the actual provider logo and model name beneath the task.
- [x] Opening or expanding the card exposes the real instructions, messages, operation activity, outcomes, blockers, and associated workspace files.
- [x] Subagent work and relevant output files belong to the parent work. Subagent costs are accounted against the parent's limits and usage.
- [x] A Subagent does not appear as a permanent Worker, independent Business, or separate earnings account. It cannot access peer Worker context or spawn further generations of Subagents.
- [x] Subagent history and recorded results remain available after completion or reload.
- [x] The design follows the existing Archipelago tokens, typography, status presentation, and responsive behavior.
- [x] Verify actual spawned execution by both kinds of parent, correct received instructions, actual provider and model display, parent result return, file access, accounting, failure, and reload persistence.

## Comments

Integrated in `7294825`. The real browser Subagent fixture and combined tool-registry tests passed. One temporary child initially uses the parent's authorized runner and scoped file abilities; model selection and multiple children follow in tickets 18 and 19.

Review corrections in `a28c111` and `64a4578` add explicitly requested research and Gmail permissions within the parent's authority, and persist child connector attribution before requests run.
