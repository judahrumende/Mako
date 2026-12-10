# Archipelago design system instructions

Read [README.md](README.md) and [the agent handoff](docs/agent-handoff.md) first. Use [the component reference](docs/components.md) for markup and [the work contract](docs/work-and-evidence.md) for host state mapping.

- Use `archipelago.tokens.json` for token edits. Run `npm run build` and `npm run check` after changes.
- Keep the dark workspace inside `ac-scope`. Use `ac-workspace` for the pane layout only.
- Keep the sampled charcoal palette, Geist, white tab selection, neutral send action, and amber execution ring.
- Use native controls and the existing host action whenever the project already owns that behavior.
- Treat the included runs, model choices, evidence, usage, host names, and notes as fixture data.
- Verify the 1268 px reference, a narrow viewport, keyboard interaction, reduced motion, and source provenance before handing work off.
