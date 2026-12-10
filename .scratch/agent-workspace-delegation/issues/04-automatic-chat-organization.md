# 04: Automatic chat organization

**What to build:** Automatically organize agent work into related Work sessions, with concise conversation titles and an explicit way for the owner to continue an older conversation.

**Blocked by:** 03: Persistent Worker conversations.

**Status:** resolved

- [x] Related work within an active Work session continues its Conversation.
- [x] Unrelated work starts a new Conversation even when previous work occurred recently.
- [x] New work after 150 minutes of inactivity starts a new Conversation when no associated work remains active.
- [x] Running associated work keeps its session open beyond that inactivity boundary.
- [x] Deliberately opening an older Conversation and sending a message overrides automatic grouping.
- [x] Each Conversation has a persistent, simple, single-line title summarizing its actual work.
- [x] Later related sessions can retain a reference to earlier work without combining their message histories.
- [x] The Chief of Staff and Worker conversation entry points use consistent session semantics. Later automatic delegation can use that same behavior.
- [x] Unrelated work is never merged solely because timestamps are close.
- [x] Verify the session boundary with a controlled clock, related and unrelated messages, long-running jobs, deliberate continuation, title generation, and reloads.

## Comments

Integrated in `4f6bba2`. The integrated session and file browser checks passed. The session classifier is conservative and local; a focused regression also verifies that "Research suppliers" followed by "Investigate supplier pricing" continues the same conversation. Ambiguous topics start a new chat rather than introducing unapproved model charges.
