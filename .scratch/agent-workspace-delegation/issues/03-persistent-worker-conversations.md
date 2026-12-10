# 03: Persistent Worker conversations

**What to build:** Give each Worker real, persistent conversations. The owner can send a message, observe its authorized job, receive the actual response, and reopen the conversation later.

**Blocked by:** 01: Live sidebar context.

**Status:** resolved

- [x] The owner can open a Worker conversation, start a new one, and send instructions directly.
- [x] A submitted message creates a durable linked job that executes through the existing supervised worker and spending checks.
- [x] The transcript displays the owner's actual instructions, real job status, response, failures, and available results.
- [x] Chats lists the selected Worker's conversations with titles, origin, and recency. Selecting a listed conversation opens the correct history.
- [x] Messages, job links, and conversation identity survive reloads and dispatcher restarts without duplicate submissions.
- [x] An owner's unsent draft and conversation selection survive recoverable submission errors.
- [x] The owner and Chief of Staff can inspect Worker conversations. Workers cannot access peer Workers' conversation records or internal identities.
- [x] Existing Chief of Staff conversations, archive behavior, manual job entry, and historical text results remain available.
- [x] Verify real message submission, job execution, response persistence, recovery, and separate Worker histories through the dashboard and provider fixtures.

## Comments

Integrated in `abbece7`. Typecheck, 27 integrated regressions, Worker conversation browser fixture, and updated sidebar fixture passed. Chief supervisory context includes bounded Worker conversation excerpts; cross-session memory retrieval is ticket 05.

Review fix `f531a28` preserves transcript ordering, adds paginated active and archived chat access, restores editable rejected drafts, and supports Enter and Jump to latest. Integrated Worker and session browser tests passed. Targeted Chief access to older Worker conversation evidence must be completed with the tool-enabled delegation slice (ticket 08).
