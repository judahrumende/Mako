# Separate conversational interpretation from authority to execute

The Owner can ask the Chief to explore a hypothetical change without authorising it. Interpret each request into scoped operations, keep local answers outside the Job dispatcher and require a separate, independently validated instruction for any effect. A Simulation, model output, viewed record or replayed conversation can never supply approval.

## Consequences

The [single active executor](0012-owner-accounts-and-cloud-execution.md) rechecks current authority, [investment limits](0018-investment-authority.md), [Business isolation](0023-share-lessons-without-sharing-customer-records.md) and [portfolio pause](0027-portfolio-autopilot-pause.md) at the point of effect. Bind required confirmation to one exact, current Action preview. Give each operation a durable identity across clients and retries. The owning domain commits the effect and receipt. Conversation history links that evidence and preserves corrections even when acknowledgement is interrupted.

## Considered options

Routing every turn through an agent Job simplifies history but can dispatch paid inference for a local question. Treating a chat acknowledgement as a financial receipt risks reporting completion before the ledger commits. Separate records in the existing stores let [Command Centre](../features/command-centre.md) recover from either interruption without repeating an uncertain effect.
