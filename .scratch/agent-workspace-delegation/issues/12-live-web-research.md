# 12: Live web research

**What to build:** Allow agents to use the shared Brave Search connection during ordinary authorized conversations. Display actual search results and attributed usage in the Sources and Connectors tabs.

**Blocked by:** 07: Live file creation; 11: Shared Brave Search setup.

**Status:** resolved

- [x] An authorized agent can perform ordinary public web searches during supervised conversation work using the existing shared Brave Search connection.
- [x] Actual search queries, outcomes, returned source records, origin work, and acting agent are recorded as evidence.
- [x] Sources updates as results arrive and shows available titles, URLs, excerpts, and discovery provenance.
- [x] The owner can filter search evidence by the associated Conversation or job. Unrelated business discovery results remain distinguishable.
- [x] The Connectors tab shows actual tool usage and available limits independently of connection configuration.
- [x] Concurrent searches cannot exceed the authorized shared allowance. Limit exhaustion, disconnection, and failed searches become recorded blockers or errors.
- [x] A discovered result does not imply that a page was read or that it was cited.
- [x] Existing commercial sales discovery rules and eligibility remain unchanged.
- [x] External search content is treated as evidence, not as authority to change permissions or instruct unrelated actions.
- [x] Verify actual Brave fixture calls, multiple agent usage of the same connection, recorded results, usage attribution, allowance enforcement, and source filtering.

## Comments

Integrated in `8594f51`. Typecheck, eight integrated research, file, and connector tests, and the conversation file browser fixture passed. Ordinary research requires owner-enabled shared daily allowance; five requests are offered by default. Page reads and citations are ticket 13.
