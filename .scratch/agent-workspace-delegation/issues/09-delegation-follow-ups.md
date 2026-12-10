# 09: Delegation follow-ups

**What to build:** Let the Chief of Staff review actual Worker results, coordinate improvements, and communicate blockers. The owner can intervene directly in a Worker conversation while the Chief of Staff remains informed.

**Blocked by:** 08: Automatic Chief of Staff delegation.

**Status:** resolved

- [x] The Worker reports actual progress, completed results, blockers, and outstanding work to the Chief of Staff.
- [x] The Chief of Staff can request improvements automatically based on the Worker's recorded outcome.
- [x] Related follow-up instructions remain in the appropriate Conversation under the established Work session rules.
- [x] The owner can send additional instructions directly in the Worker's conversation. The Chief of Staff receives the relevant instructions and subsequent outcome.
- [x] Both agents' views link to the actual messages, job states, errors, and follow-up results.
- [x] Automated reviews and follow-ups respect applicable time, request, permission, and spending limits.
- [x] When a requirement cannot be satisfied within existing authority, record the blocker and surface the applicable existing owner decision or recovery action.
- [x] Retry and recovery do not duplicate instructions, assignments, or externally observable effects.
- [x] Verify an initial result followed by a real revision request, direct owner intervention, a blocked follow-up, and preservation of the linked history.

## Comments

Integrated in `ccfab35`. The combined delegation, file inspection and subagent regression run passed 12 tests. Automatic revisions are bounded to two requests per work identity.
