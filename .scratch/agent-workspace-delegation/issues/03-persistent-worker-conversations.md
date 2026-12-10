# 03: Persistent Worker conversations

**What to build:** Give each Worker real, persistent conversations. The owner can send a message, observe its authorized job, receive the actual response, and reopen the conversation later.

**Blocked by:** 01: Live sidebar context.

**Status:** ready-for-agent

- [ ] The owner can open a Worker conversation, start a new one, and send instructions directly.
- [ ] A submitted message creates a durable linked job that executes through the existing supervised worker and spending checks.
- [ ] The transcript displays the owner's actual instructions, real job status, response, failures, and available results.
- [ ] Chats lists the selected Worker's conversations with titles, origin, and recency. Selecting a listed conversation opens the correct history.
- [ ] Messages, job links, and conversation identity survive reloads and dispatcher restarts without duplicate submissions.
- [ ] An owner's unsent draft and conversation selection survive recoverable submission errors.
- [ ] The owner and Chief of Staff can inspect Worker conversations. Workers cannot access peer Workers' conversation records or internal identities.
- [ ] Existing Chief of Staff conversations, archive behavior, manual job entry, and historical text results remain available.
- [ ] Verify real message submission, job execution, response persistence, recovery, and separate Worker histories through the dashboard and provider fixtures.
