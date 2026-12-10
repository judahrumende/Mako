# CI and fleet restore

- [x] Read the Principles section of the poteto-mode skill.
- [x] Phase A: Frame. CI must run both existing checks using locked dependencies. Restore must recover a disposable fleet and reject a damaged backup. Live work needs a dedicated key and a consenting buyer.
- [x] Phase B: Design the workflow. Use the existing fixture scripts in CI. Use a versioned manifest of paths and hashes alongside one offline snapshot, rather than a manifest that refers to independently produced backups.
- [ ] Phase C: Run the loop.
  - [x] Run browser and commercial checks under Node 22 with CI commands.
  - [x] Back up and restore disposable state. Verify restored records and rejection of damage and overwrite.
  - [ ] Live smoke test. Blocked until a dedicated capped OpenRouter key is available.
  - [ ] Buyer validation. Blocked until there is an authorized buyer and approved supplier data.
- [x] Phase D: Keep the audit trail.
- [x] Phase E: Verify and hand back. Typecheck, build, unit suite, and all three fixture commands passed locally. Hosted GitHub Actions has not run.
