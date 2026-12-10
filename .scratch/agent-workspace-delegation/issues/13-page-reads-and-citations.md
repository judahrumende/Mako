# 13: Page reads and citations

**What to build:** Give the Sources tab reliable, clickable evidence of pages an agent actually accesses and references. Distinguish discovery, page reads, citations, and failed access.

**Blocked by:** 12: Live web research.

**Status:** resolved

- [x] Authorized public research work can access a permitted source and record the actual access outcome and material returned.
- [x] Source evidence distinguishes discovered results, confirmed page reads, explicit references or citations, blocked access, and failed access.
- [x] Each recorded Source is linked to its actual originating Conversation or job and acting agent.
- [x] The owner can open a recorded source link and inspect its title, available excerpt, and provenance.
- [x] Inline references and inspector entries use consistent source identity. Repeated references are grouped within the appropriate scope without merging unrelated evidence.
- [x] Search snippets and model-generated URLs are not mislabeled as confirmed page reads. Unassociated historical discovery is not presented as a citation for the current answer.
- [x] Source access respects existing authorization and treats returned content as data, without granting authority to change permissions or initiate unrelated work.
- [x] The Sources tab updates during work and accurately presents blocked, failed, unavailable, and empty states.
- [x] Verify successful and failed source access, a discovered but unread result, explicit citation association, actual clickable links, repeated references, and conversation filtering with deterministic fixtures.

## Comments

Integrated in `ddfaafd`. Real dashboard source fixtures verify scoped discovery, confirmed page access, and citation identity. Reads support bounded HTML/plain text over eligible public IPv4 destinations and discovered same-origin redirects.

Review corrections in `8d79b14` and `64a4578` preserve earlier verified links after a blocked read and require the exact confirmed `sourceId` and `readId` pair for citations, including parallel child research.
