# 12: Live web research

**What to build:** Allow agents to use the shared Brave Search connection during ordinary authorized conversations. Display actual search results and attributed usage in the Sources and Connectors tabs.

**Blocked by:** 07: Live file creation; 11: Shared Brave Search setup.

**Status:** ready-for-agent

- [ ] An authorized agent can perform ordinary public web searches during supervised conversation work using the existing shared Brave Search connection.
- [ ] Actual search queries, outcomes, returned source records, origin work, and acting agent are recorded as evidence.
- [ ] Sources updates as results arrive and shows available titles, URLs, excerpts, and discovery provenance.
- [ ] The owner can filter search evidence by the associated Conversation or job. Unrelated business discovery results remain distinguishable.
- [ ] The Connectors tab shows actual tool usage and available limits independently of connection configuration.
- [ ] Concurrent searches cannot exceed the authorized shared allowance. Limit exhaustion, disconnection, and failed searches become recorded blockers or errors.
- [ ] A discovered result does not imply that a page was read or that it was cited.
- [ ] Existing commercial sales discovery rules and eligibility remain unchanged.
- [ ] External search content is treated as evidence, not as authority to change permissions or instruct unrelated actions.
- [ ] Verify actual Brave fixture calls, multiple agent usage of the same connection, recorded results, usage attribution, allowance enforcement, and source filtering.
