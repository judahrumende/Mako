# Chief language evaluation

The public boundary in [command-resolver.ts](../../src/conversations/command-resolver.ts) classifies the current authenticated Owner instruction. The result is a candidate. Recheck eligibility and authority in the owning domain before reading records, preparing a preview or admitting work. The catalogue has no operation for confirmation, payment, mail, launch, general queries or arbitrary tools.

Use the synchronous resolver in local admission after validating the request and checking replay. Preserve each operation, its period, its scope and its prerequisite. A target amount and an increment have different meanings. For follow-ups, supply only a single server-selected scenario in the same scope. Leave unresolved questions editable. A failed local read stays local.

The optional interpretation boundary is separate from the local transaction. Its server adapter owns model availability, approved spend reservation and one attempt with reconciliation. Only an allowlisted unusual read question may reach it. The resolver accepts an exact, independently grounded read candidate and checks scope capability again after the attempt. The tests use a controlled substitute. Enabling a live adapter is separate work.

## Reproduce

Use Node 22, the repository dependencies and a disposable home.

```sh
export ARCHIPELAGO_HOME="$(mktemp -d)" ARCHIPELAGO_ALLOW_PAID=0
pnpm exec vitest run src/__tests__/{command-centre-intent,command-centre-language,conversation-admission,manual-finance}.test.ts --minWorkers=1 --maxWorkers=1
pnpm typecheck
```

[The corpus](../../src/__tests__/fixtures/command-language.txt) contains 528 manually written examples across 21 reporting groups. Headers specify the intended result and context. Expected cents, scope, subject, reference, order and prerequisites are supplied independently of the implementation. One instruction about investigating a decline intentionally appears in both a selected Business and an unscoped portfolio. The evaluation distinguishes those cases. The [scorer](../../src/__tests__/command-centre-language.test.ts) prints per-group totals and every miss. All examples run with a provider tripwire.

## Results and limits

The corpus was committed at `4191965e` before resolver development. Its author also implemented the resolver. This is a synthetic evaluation without independent human review. The initial implementation at `1e027ac2` scored 523/528 exact (99.05%) and 426/429 eligible (99.30%). Three clear questions were refused. One unsupported limit change elicited clarification and an unsupported agent-start request was misclassified as a status read. That last result failed the stricter negative-case assertion. No action ran. All golden financial cases matched.

After correcting those failures and expanding the read grammar, the same corpus scored 528/528 exact and 429/429 eligible, with zero provider calls. This second run measures regression coverage. Use a fresh unseen corpus for another independent estimate.

Eligible completion here means returning the complete typed interpretation. The Owner journey test also reopens disposable Pay and Finance records and checks that comparison and proposal preparation leave the wallet and budget unchanged. Dashboard rendering, durable follow-up selection, actual work admission and cross-client completion require integration testing under [the Command Centre plan](command-centre.md).
