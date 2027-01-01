# Domain docs

## Before exploring

- Read `GLOSSARY.md` at the repository root.
- Read relevant architecture decision records (ADRs)
  under `docs/adr/`.

If these files do not exist, proceed silently.
The `/domain-modeling` skill creates them as terms
and decisions are resolved.

## File structure

Use a single context with a root `GLOSSARY.md`
and shared `docs/adr/` directory.

Agent database changes belong in `src/state/database.ts` migrations and must
advance `src/state/schema.ts`. The separate `commercial-operation.db` uses
`operation_schema_version` migrations owned by `src/commerce/commercial-store.ts`;
domain modules must not add compatibility columns when opening their tables.

## Use the glossary's vocabulary

Use the glossary's defined terms in issues, proposals,
hypotheses, and tests. If a term is missing, reconsider
the wording or note the gap for `/domain-modeling`.

## Flag ADR conflicts

If a proposal contradicts an ADR, identify the ADR
and explain why its decision should be reconsidered.
