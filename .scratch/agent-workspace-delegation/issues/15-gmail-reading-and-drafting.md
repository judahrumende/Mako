# 15: Gmail reading and drafting

**What to build:** Enable agents to search and read the authorized shared Gmail account and prepare ordinary email drafts during real conversation work, with attributable tool activity.

**Blocked by:** 07: Live file creation; 14: Shared Gmail setup.

**Status:** resolved

- [x] The Chief of Staff and independent authorized Workers can search and read email through the same connected Gmail account during assigned work.
- [x] Agents can prepare ordinary email drafts using the relevant mailbox context. Draft creation is distinguishable from a completed send.
- [x] The conversation records meaningful mail operation inputs, outcomes, blockers, and applicable mailbox or thread references without revealing credentials.
- [x] Connectors displays real mailbox usage attributed to the acting agent and originating work.
- [x] Each Worker can use the shared authorized mailbox without receiving other Workers' internal conversations, identities, memories, or Business files.
- [x] Disconnected or insufficiently authorized access results in a visible blocker and the existing setup or reconnect action.
- [x] Commercial sales and paid report drafts remain subject to their existing review and delivery workflows.
- [x] No email is sent as a side effect of searching, reading, or preparing a draft.
- [x] Verify actual fixture mailbox requests and draft preparation from two independent Workers, including usage attribution, permission failure, and preserved commercial controls.

## Comments

Integrated in `034c7f0`. Fixture-driven shared Gmail reads and locally stored, Business-scoped drafts passed with the combined conversation tool registry. Ordinary sending remains ticket 16.
