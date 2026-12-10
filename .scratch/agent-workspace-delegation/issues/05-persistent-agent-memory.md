# 05: Persistent agent memory

**What to build:** Let agents remember relevant work from previous Conversations while keeping each Worker's Business memory independent.

**Blocked by:** 04: Automatic chat organization.

**Status:** ready-for-agent

- [ ] A Worker retains complete durable message and work history across Work sessions.
- [ ] In a later session, a Worker can retrieve relevant earlier instructions, results, blockers, decisions, and available file references.
- [ ] Retrieval uses the agent's actual retained evidence. It does not fabricate past decisions or outcomes.
- [ ] The amount of history supplied to a model request is bounded without deleting the complete history.
- [ ] Workers cannot retrieve peer Workers' conversations, memories, internal identities, or workspaces through agent-facing memory operations.
- [ ] The Chief of Staff can inspect fleet conversations and retrieve relevant supervisory context without exposing unrelated Business context to Workers.
- [ ] Existing memory records and historical Chief of Staff conversations remain usable.
- [ ] Verify a later conversation recalls relevant previous work using actual model input and response fixtures. Include an unrelated prior conversation and private facts belonging to another Worker.
