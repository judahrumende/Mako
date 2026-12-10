# 11: Shared Brave Search setup

**What to build:** Configure Brave Search once at the Chief of Staff level and expose actual connection state, authorized capabilities, and available usage limits in the fleet's Connectors tab.

**Blocked by:** 01: Live sidebar context.

**Status:** resolved

- [x] Chief of Staff onboarding offers a one-time Brave Search configuration step that can be skipped.
- [x] An existing fleet can configure or reconnect Brave Search without recreating the Chief of Staff or configuring every Worker.
- [x] Authorized agents can see the shared capability and its actual connection status in their Connectors tab.
- [x] Connected, disconnected, unavailable, and unverified states reflect the real configuration and connection evidence.
- [x] The owner can inspect the granted capability and available shared usage limit without exposing the secret credential.
- [x] Credentials remain private and do not enter browser drafts, agent messages, public activity, or fleet backups.
- [x] Existing legacy connections and the separate sales discovery workflow remain usable with their established restrictions.
- [x] Verify skipped setup, successful fixture connection, invalid or unavailable connection, reconnect, reload persistence, and visibility from multiple agents.

## Comments

Integrated in `3562ba9`. Brave dashboard setup, sales regression, and integrated typecheck passed. Provider quota is explicitly unknown; ordinary research and its bounded shared allowance are ticket 12.
