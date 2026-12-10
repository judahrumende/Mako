# 11: Shared Brave Search setup

**What to build:** Configure Brave Search once at the Chief of Staff level and expose actual connection state, authorized capabilities, and available usage limits in the fleet's Connectors tab.

**Blocked by:** 01: Live sidebar context.

**Status:** ready-for-agent

- [ ] Chief of Staff onboarding offers a one-time Brave Search configuration step that can be skipped.
- [ ] An existing fleet can configure or reconnect Brave Search without recreating the Chief of Staff or configuring every Worker.
- [ ] Authorized agents can see the shared capability and its actual connection status in their Connectors tab.
- [ ] Connected, disconnected, unavailable, and unverified states reflect the real configuration and connection evidence.
- [ ] The owner can inspect the granted capability and available shared usage limit without exposing the secret credential.
- [ ] Credentials remain private and do not enter browser drafts, agent messages, public activity, or fleet backups.
- [ ] Existing legacy connections and the separate sales discovery workflow remain usable with their established restrictions.
- [ ] Verify skipped setup, successful fixture connection, invalid or unavailable connection, reconnect, reload persistence, and visibility from multiple agents.
