# 10: Delegated file access

**What to build:** Let the Chief of Staff inspect and use the actual output files of a Worker it delegated to, without duplicating those files or expanding peer Worker access.

**Blocked by:** 08: Automatic Chief of Staff delegation.

**Status:** resolved

- [x] A Worker-produced workspace file can be linked to the originating Delegation, job, and Conversation using recorded file provenance.
- [x] The Chief of Staff can discover the associated output references from the delegated result and open the actual authorized file.
- [x] The owner can navigate between the Chief of Staff's delegation activity, Worker result, and real file preview or download.
- [x] The Chief of Staff can use authorized output content in its own follow-up work without requiring another filesystem copy.
- [x] References preserve the owning Worker's workspace and original work association. A file is not attributed to the Chief of Staff merely because it was inspected.
- [x] Workers retain isolated workspaces and cannot follow another Worker's private output references.
- [x] Missing, removed, unavailable, or unauthorized files produce accurate states rather than invented contents.
- [x] Verify a real delegated job that creates a file, returns the output reference, and makes its actual contents available to the Chief of Staff and owner.

## Comments

Integrated in `e989c06`. Typecheck and six integrated delegation, file, and memory tests passed, including original Worker file access from the Chief and missing-file handling.
