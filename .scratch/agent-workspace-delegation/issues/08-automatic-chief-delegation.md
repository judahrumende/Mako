# 08: Automatic Chief of Staff delegation

**What to build:** Let the Chief of Staff automatically assign authorized work to the relevant Worker, start its real job, and receive its result. The owner can follow the same Delegation from either agent's conversation.

**Blocked by:** 02: Parallel worker execution; 04: Automatic chat organization; 07: Live file creation.

**Status:** resolved

- [x] An ordinary request to the Chief of Staff can produce a real, authorized Delegation to the appropriate Worker in its own Business.
- [x] Ordinary conversation work uses the authorized tool-capable mode without requiring a separate file-mode selection. An explicit text-only option and the existing manual reviewed job path remain available.
- [x] An accepted Delegation creates durable linked instructions, Worker job, and conversation records. The Worker receives the exact assigned task.
- [x] Work uses the established session grouping rules. A Delegation does not create an unrelated or duplicate Conversation.
- [x] The Chief of Staff displays an actual delegation event, with a direct link to the assigned Worker's conversation and real work status.
- [x] The Worker's transcript records the originating Chief of Staff instructions, progress, response, failures, and results.
- [x] The Chief of Staff can inspect a specific earlier Worker Conversation through authorized scoped tools, beyond the bounded recent excerpts supplied to initial prompts.
- [x] Completed or failed work returns its real outcome to the originating Chief of Staff conversation. The Chief of Staff can continue from that outcome.
- [x] A waiting Chief of Staff does not hold an exclusive execution resource that prevents the assigned Worker from running.
- [x] Missing authorization, paused agents, exhausted limits, and queued work are accurately reported rather than shown as active delegation.
- [x] Preserve existing owner decision gates, Business independence, manual jobs, and spending limits. Workers receive no peer Worker context.
- [x] Reloads, repeated submissions, and interrupted dispatch do not cause duplicate assignments or fabricated results.
- [x] Prove the complete workflow with real dashboard interaction and provider fixtures, including exact Worker instructions, genuine execution, navigation from both agents, and linked result return.

## Comments

Integrated in `0308dc8`, including the shared tool registry and persistent memory. The actual delegation fixture verifies exact instructions, linked Worker history, result return after restart, and scoped earlier history. Existing unsettled report work conservatively blocks new automatic assignments to the affected Worker; unrelated work remains available through reviewed jobs.
