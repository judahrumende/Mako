# 20: End-to-end acceptance

**What to build:** Verify the complete live agent workspace through a realistic delegated Business task. Exercise coordination, sources, files, shared connectors, Subagents, memory, parallel work, and the existing approval boundaries together.

**Blocked by:** 05: Persistent agent memory; 09: Delegation follow-ups; 10: Delegated file access; 13: Page reads and citations; 16: Automatic ordinary email sending; 18: Intelligent model selection; 19: Parallel subagents.

**Status:** resolved

- [x] Starting from a configured disposable fleet, the owner sends a genuine request through the dashboard and the Chief of Staff delegates work to the appropriate Worker.
- [x] The owner can follow live execution from the Chief of Staff to the Worker and into real, overlapping Subagent activity, including actual model/provider information and expandable evidence.
- [x] The Worker uses fixture research, records genuine source access and citations, creates nested workspace files, and returns results and authorized file references to the Chief of Staff.
- [x] A routine authorized email uses the shared connection and records its actual fixture outcome without per-message approval. A simultaneous independent Business uses its own work context, and conflicting thread sends are prevented.
- [x] An interrupted or inadequate task produces real blockers or improvement instructions. Direct owner intervention and the Chief of Staff's follow-up are reflected in the linked history.
- [x] A later related Work session creates a new titled Conversation and recalls relevant earlier work. Explicit continuation of an old Conversation also works.
- [x] Demonstrate independent Worker memory, workspaces, and Business attribution. Subagent costs belong to their parent and shared connector usage does not change unrelated earnings.
- [x] Verify exact report settlement, reversals, paid inference limits, commercial sales approval, paid report delivery approval, and permanent Worker creation approval using the existing regression checks.
- [x] Verify reload and dispatcher recovery, duplicate submission prevention, paused and disconnected states, legacy data, and empty-fleet behavior.
- [x] Verify all five sidebar tabs and work filters using actual recorded evidence. Check the design kit's reference width, narrow drawers, keyboard interaction, focus and draft preservation, reduced motion, source links, file previews and downloads, and Subagent card placement.
- [x] Run type checking and the relevant regression suite under the supported Node.js runtime. Address failures that affect the agreed feature or preserved behavior.
- [x] Use a disposable fleet and deterministic provider, Brave Search, and Gmail fixtures at the external boundaries. Do not incur live charges, send real email, or perform live financial transactions as part of acceptance.

## Comments

Integrated acceptance in `6f8a5fb`; the scenario passes in Chrome and WebKit. The evidence map is `docs/agents/delegated-business-acceptance.md`. Final review corrections through `caf85e1` passed Node 22 typecheck and the entire suite (67 files, 725 tests), including independent background child result collection, exact citation identity, connector attribution and commercial approval checks. No live external operations were used.
