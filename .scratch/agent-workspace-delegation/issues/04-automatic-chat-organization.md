# 04: Automatic chat organization

**What to build:** Automatically organize agent work into related Work sessions, with concise conversation titles and an explicit way for the owner to continue an older conversation.

**Blocked by:** 03: Persistent Worker conversations.

**Status:** ready-for-agent

- [ ] Related work within an active Work session continues its Conversation.
- [ ] Unrelated work starts a new Conversation even when previous work occurred recently.
- [ ] New work after 150 minutes of inactivity starts a new Conversation when no associated work remains active.
- [ ] Running associated work keeps its session open beyond that inactivity boundary.
- [ ] Deliberately opening an older Conversation and sending a message overrides automatic grouping.
- [ ] Each Conversation has a persistent, simple, single-line title summarizing its actual work.
- [ ] Later related sessions can retain a reference to earlier work without combining their message histories.
- [ ] The Chief of Staff and Worker conversation entry points use consistent session semantics. Later automatic delegation can use that same behavior.
- [ ] Unrelated work is never merged solely because timestamps are close.
- [ ] Verify the session boundary with a controlled clock, related and unrelated messages, long-running jobs, deliberate continuation, title generation, and reloads.
