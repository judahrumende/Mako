# 14: Shared Gmail setup

**What to build:** Configure one Gmail account at the Chief of Staff level for authorized fleet use. The owner can inspect its permissions and real connection status without connecting every Worker separately.

**Blocked by:** 01: Live sidebar context.

**Status:** ready-for-agent

- [ ] Chief of Staff onboarding offers optional one-time Gmail authorization through the existing supported account connection flow.
- [ ] The owner can configure or reconnect Gmail for an existing fleet without recreating the Chief of Staff.
- [ ] The authorization reflects the agreed shared mailbox capabilities for search, read, draft, and ordinary send.
- [ ] Authorized agents see the shared capability in Connectors without separate account authorization.
- [ ] Connection status and granted permissions reflect actual account and authorization evidence. Expired, disconnected, unavailable, and healthy states are distinguishable.
- [ ] The authorization flow preserves private credentials and excludes them from agent messages, public activity, browser drafts, and fleet backups.
- [ ] Existing Gmail sales connections and commercial approval workflows are preserved. Connection setup alone does not send mail or remove any commercial gate.
- [ ] Verify skip, completed fixture authorization, denied or expired access, reconnection, reload persistence, and access status from independent agents.
