# 06: Cursor-style file explorer

**What to build:** Turn Files into an actual workspace explorer, inspired by Cursor, with expandable folders, file-type icons, live refresh, previews, and downloads through the existing authorized file facilities.

**Blocked by:** 01: Live sidebar context.

**Status:** ready-for-agent

- [ ] Files lists real files and folders within the selected agent's workspace, with appropriate file-type icons and relative paths.
- [ ] Folders expand and collapse. The explorer updates when the actual filesystem changes and preserves expansion and selected-file state.
- [ ] The owner can open permitted read-only previews and download the actual file contents. Unsupported preview types remain downloadable where authorized.
- [ ] A text-only job result is distinguishable from a workspace file and is never presented as an invented file.
- [ ] Existing files whose originating work is unknown remain accessible in the agent-wide view without fabricated provenance.
- [ ] Switching agents changes the file root and prevents accidental cross-agent access through stale selections.
- [ ] Existing workspace containment, path authorization, and file access restrictions apply to listing, preview, and download.
- [ ] Pending, missing, inaccessible, unpreviewable, loading, and empty states have accurate treatments.
- [ ] The explorer uses the Archipelago design system, supports keyboard navigation, and works in the inspector drawer.
- [ ] Verify actual nested files, content previews, downloads, workspace changes, and isolated agent roots using disposable workspaces.
