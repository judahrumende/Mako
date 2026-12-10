# 05: Persistent agent memory

**What to build:** Let agents remember relevant work from previous Conversations while keeping each Worker's Business memory independent.

**Blocked by:** 04: Automatic chat organization.

**Status:** resolved

- [x] A Worker retains complete durable message and work history across Work sessions.
- [x] In a later session, a Worker can retrieve relevant earlier instructions, results, blockers, decisions, and available file references.
- [x] Retrieval uses the agent's actual retained evidence. It does not fabricate past decisions or outcomes.
- [x] The amount of history supplied to a model request is bounded without deleting the complete history.
- [x] Workers cannot retrieve peer Workers' conversations, memories, internal identities, or workspaces through agent-facing memory operations.
- [x] The Chief of Staff can inspect fleet conversations and retrieve relevant supervisory context without exposing unrelated Business context to Workers.
- [x] Existing memory records and historical Chief of Staff conversations remain usable.
- [x] Verify a later conversation recalls relevant previous work using actual model input and response fixtures. Include an unrelated prior conversation and private facts belonging to another Worker.

## Comments

Integrated in `12ca11c`. Typecheck and 14 integrated memory, dashboard, file, and workspace tests passed. Recall uses durable recorded history without additional model requests, with targeted Chief lookup covered by ticket 08.
