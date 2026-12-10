# 07: Live file creation

**What to build:** Allow ordinary supervised conversation work to create and inspect real files in the agent's authorized workspace. Record tool activity and file provenance so the owner can watch the outputs appear.

**Blocked by:** 03: Persistent Worker conversations; 06: Cursor-style file explorer.

**Status:** ready-for-agent

- [ ] An authorized agent can create real files during a Conversation using the existing scoped workspace capabilities through supervised execution.
- [ ] Tool-enabled conversation work retains applicable request, execution, permission, and spending limits.
- [ ] The transcript records actual file operations, their relevant inputs and outcomes, and any failure or blocker. No credentials or private reasoning appear in the activity detail.
- [ ] Created or changed files appear in the Files tree while work is active, and their previews reflect actual contents.
- [ ] Record the acting agent, originating Conversation, and job for observed file operations.
- [ ] Conversation and job filters display correctly associated files. Files with unknown provenance remain in the agent-wide explorer without inferred associations.
- [ ] Work stays inside the agent's workspace. No other Worker's files or private agent state become accessible.
- [ ] A text response mentioning a filename, without a real file operation or existing authorized file, does not create a file record.
- [ ] Verify an actual model-directed file operation using provider fixtures, including nested outputs, a failed operation, live inspector updates, and real downloaded contents.
