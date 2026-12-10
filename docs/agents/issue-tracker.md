# Issue tracker: Local Markdown

Issues and specs live as markdown files in `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`.
- The spec is `.scratch/<feature-slug>/spec.md`.
- Each implementation ticket has its own file at
  `.scratch/<feature-slug>/issues/<NN>-<slug>.md`,
  numbered from `01`.
- Record issue state in a `Status:` line near the top of each issue file.
- Append comments under a `## Comments` heading.

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/`.
Create the directory if needed.

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path.

## Wayfinding operations

- Map: `.scratch/<effort>/map.md` holds Notes,
  Decisions-so-far, and Fog.
- Child ticket: `.scratch/<effort>/issues/NN-<slug>.md`.
  Record its `Type:` (`research`, `prototype`, `grilling`,
  or `task`) and `Status:` (`claimed` or `resolved`).
- Blocking: use a `Blocked by: NN, NN` line.
  A ticket is unblocked when every listed ticket is resolved.
- Frontier: select the first open, unblocked, unclaimed
  ticket by number.
- Claim: set `Status: claimed` before starting work.
- Resolve: append an `## Answer`, set `Status: resolved`,
  and add a summary and link to the map's Decisions-so-far.
