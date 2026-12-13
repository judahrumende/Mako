# Mako #97 work checklist

- [x] Trace the affected subsystem.
- [x] Sketch two data shapes and choose one with one owner per fact.
- [x] **Blocking first steps.** Confirm #97/#60 and the existing source findings before changing files.
- [x] **Independent workstreams.** n/a: service response and owner page share one bounded contract and must be verified together.
- [x] **Shared mutable state.** Keep the comparison read-only and derive experiment deadline from its recorded start; no new persisted/shared mutable state.
- [x] **Smallest safe decomposition.** One owner is safest because the service response and its normal-page consumer form one feature contract.
- [x] Write the failing API and page assertions, then run them before implementation.
- [x] Add comparison rationale, denominator labels, budget and deadline to the normal Sales path.
- [x] Run targeted checks under Node 22, typecheck, inspect diff and incorporate latest integration ancestry.
- [x] Run `graphify update .` and inspect the resulting repository state.

## Verification

- The before-change `sales-dashboard.test.ts` failed because `/api/sales` returned no `experimentComparison`.
- Chromium: 40 tests passed across sales-dashboard, sales-demand, sales-history, sales-opportunities and operating-mandate.
- WebKit: sales-dashboard passed.
- `pnpm typecheck`, JavaScript syntax check and `git diff --check` passed.
- `pnpm build:workspace` remains blocked by missing `motion/react`, `@phosphor-icons/react/dist/ssr`, `clsx` and `tailwind-merge` packages in linked `node_modules`.
- `graphify update .` completed; SQL extraction warning remains because `tree_sitter_sql` is unavailable.
- Integration ancestry: merged `integration/commercial-68` tip `ad0bc08871feee862b2664020879fefaaa6984a1` in local merge commit `234a305`; original #97 base `9b69a161785a649bc9fcccc3dc79d28c6b5eed23` is preserved as first parent.
- No live buyer contact, email, spend, invoice, push or issue closure.
