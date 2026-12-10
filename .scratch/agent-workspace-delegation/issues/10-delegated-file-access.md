# 10: Delegated file access

**What to build:** Let the Chief of Staff inspect and use the actual output files of a Worker it delegated to, without duplicating those files or expanding peer Worker access.

**Blocked by:** 08: Automatic Chief of Staff delegation.

**Status:** ready-for-agent

- [ ] A Worker-produced workspace file can be linked to the originating Delegation, job, and Conversation using recorded file provenance.
- [ ] The Chief of Staff can discover the associated output references from the delegated result and open the actual authorized file.
- [ ] The owner can navigate between the Chief of Staff's delegation activity, Worker result, and real file preview or download.
- [ ] The Chief of Staff can use authorized output content in its own follow-up work without requiring another filesystem copy.
- [ ] References preserve the owning Worker's workspace and original work association. A file is not attributed to the Chief of Staff merely because it was inspected.
- [ ] Workers retain isolated workspaces and cannot follow another Worker's private output references.
- [ ] Missing, removed, unavailable, or unauthorized files produce accurate states rather than invented contents.
- [ ] Verify a real delegated job that creates a file, returns the output reference, and makes its actual contents available to the Chief of Staff and owner.
