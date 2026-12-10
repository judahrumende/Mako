# 01: Live sidebar context

**What to build:** Make the existing right inspector reflect the selected agent and work context. Home displays genuine work activity and owner decisions while the owner navigates between agents and jobs.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Home displays real Needs you, In progress, Planned, Closed, and Automations groups from existing job, review, and schedule records.
- [x] Selecting another agent changes the inspector's context. Selecting a job narrows the relevant evidence without attributing unrelated work to it.
- [x] Establish a consistent selected-agent and selected-work context for all five inspector tabs, including a distinct agent-wide view.
- [x] Queued, running, blocked, completed, failed, and unavailable execution states reflect actual job evidence.
- [x] New activity appears while the workspace is open. Failed refreshes retain known information and indicate that current status is unconfirmed.
- [x] Empty and partially available records have distinct treatments. Existing historical records remain visible.
- [x] Switching tabs or refreshing preserves the active conversation, draft, scroll position, and keyboard focus.
- [x] The inspector follows the existing Archipelago design system and works at desktop and narrow drawer widths.
- [x] Verify the behavior using real dashboard reads and disposable jobs, including stale activity, paused agents, and agent switching.

## Comments

Integrated in `da20132`. The real dashboard sidebar fixture and typecheck passed after integration.

Review fixes in `18474e5` restore visible timing, retain last-confirmed blocked status, label stale chat history, and fetch detailed current job evidence. The expanded dashboard check passed.
