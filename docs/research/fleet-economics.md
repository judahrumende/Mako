# What 5,000 identities would cost

[Wayfinder #52](https://github.com/judahrumende/Mako/issues/52) · 13 December 2026 · USD list prices, before tax

**Fund work, not identity count.** A local identity with no calls, mailbox or paid seat adds no metered provider usage. At 5,000 active identities, ten example model calls each day cost $2,250 over 30 days before cache writes. One basic search and one service email each day per active identity add $1,502 in managed usage with one shared inbox, plus platform costs. Neither the workload nor permission to run it is established. In particular, **exclude promotional sends through Composio** under its public terms.

## What the current product buys

At [Mako 835b3a4](../../AGENTS.md#L67-L85), guided agents use the Luna API, with ChatGPT plan sharing as backup. Initial reviews can queue on creation: creating agents through setup is **not** an idle experiment. Default model ceilings are $0.02 per request and $10 per agent per UTC calendar month, subject to approved business limits. Thus 5,000 default allowances expose up to $50,000 in a calendar month before tighter limits, not a prepaid balance, entitlement or expected bill. A rolling 30 days can cross a reset.

[Sales](../../AGENTS.md#L105-L130) uses [one fleet connection and stable user ID](../../src/integrations/business-mcp.ts#L154-L186), not one per Worker. [Business sales](../../src/integrations/business-sales.ts) reserves published rates against a separate allowance, buys or extends one inbox for one month with approval, and normally polls no faster than every 15 minutes, five results per page. Extra reads, reconciliation and forced polls can add calls. Keep the original inbox for existing threads. A shared sender does not give Teams access to one another's mail.

## Model capacity

- [OpenAI's catalog](https://developers.openai.com/api/docs/models/gpt-6-luna/) lists `gpt-6-luna` for Responses. [Standard pricing](https://developers.openai.com/api/docs/pricing/) per million tokens: $0.10 input, $0.50 output, $0.01 cache read, $0.125 default 30-minute write, $0.25 12-hour write. [Cache lifetimes](https://developers.openai.com/api/docs/guides/prompt-caching/) matter: [the local reservation](../../src/inference/chatgpt.ts#L9-L13) of 125 and 500 nanodollars per input and output token covers default writes, **not** 12-hour writes, Fast mode or regional surcharges. Reject unpriced settings. [Dispatch](../../src/inference/chatgpt.ts#L122-L162) counts input first and reserves against the output limit (at most 2,048), not predicted visible text.
- [OpenAI limits](https://developers.openai.com/api/docs/guides/rate-limits/) are organization/project and model dependent, not multiplied by users. Published Luna tiers below are reference ceilings, not observed access. The free tier lists no Luna support. Credit purchases are qualification thresholds, not monthly subscription fees.

| Tier | Total credit purchases | Monthly usage limit | Requests/min | Tokens/min |
|---|---:|---:|---:|---:|
| Build | $5 | $500 | 5,000 | 2,000,000 |
| Launch | $100 | $5,000 | 10,000 | 10,000,000 |
| Grow | $500 | $200,000 | 30,000 | 180,000,000 |

Use a [project service account](https://developers.openai.com/api/docs/guides/production-best-practices/) for the application. [OpenAI's agreement §§2–3](https://openai.com/policies/services-agreement/) bars sharing individual credentials, transferring API keys and circumventing limits. Check [organization, project and key limits](https://developers.openai.com/api/docs/guides/spend-limits/), balance and actual model access before funding. Never multiply keys to raise quotas.

[Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) requires user authorization and a persistent host identity; the local/open-source flow does not establish paid hosted eligibility. [Discover models per selected account](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). [Shared usage windows](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions) and [weekly app limits](https://developers.openai.com/codex/sign-in-with-chatgpt) reserve no capacity. The [preview](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) requires streaming without storage and omits `max_output_tokens` and `background`. Do not count this as bounded paid-work capacity. [Optional API credits](https://developers.openai.com/api/docs/guides/chatgpt-api-credits/) are a separate, expiring benefit. Budget no discount or automatic fallback for funded work; pause on lost authorization until explicit Continue.

## Search and business mail

| Route | Published economics and constraints |
|---|---|
| [Composio Platform](https://composio.dev/pricing/platform), SDK/MCP | Hobby: $0, $2 starting credit, hard cap. Pro: $29/month with $29 monthly credit, no rollover. Both include 100,000 executions/month; Pro then $0.0003 each. Managed OAuth apps have a 20,000 subset and other execution modes can add charges. Instant uses provider accounts and **also** counts regular calls. Do not assume the managed OAuth subset applies to Instant or that it never does without billing confirmation. [Organization-wide fixed minute](https://docs.composio.dev/reference/rate-limits): Hobby 2,000, Pro 10,000 authenticated requests, including non-execution traffic; upstream limits still apply. |
| [Tavily Instant](https://docs.composio.dev/toolkits/tavily.md) | `TAVILY_SEARCH` basic only, $0.008/search. Use the displayed price without applying the advertised discount again. No separate Tavily key or direct-plan quota assumed. |
| [Agent Mail Instant](https://docs.composio.dev/toolkits/agent_mail.md) | Create/extend $2/inbox/month upfront; send/reply $0.002/email; list messages, list pod inboxes and get thread $0 provider charge, still executions. Use the signed inbox ID for tools and public address for correspondence. Preserve expiry and confirm renewal. No public managed sending allowance established here. |
| [Direct AgentMail](https://agentmail.to/pricing) | Separate contract: Free 3 inboxes, 100 emails/day, 3,000/month; Developer $20/month, 10 inboxes, 100/5 min, 1,000/day, 10,000/month; Startup $200/month, 150 inboxes, 1,500/5 min, 15,000/day. These are **not** Composio quotas. |
| [Legacy Brave Search](https://brave.com/search/api/) | $5/1,000 searches, $5 monthly credit, 50 queries/s. Current one daily fleet sales search gives $0.15 gross over 30 days. Brave specifies custom terms for storage; confirm rights before retaining results as leads. |
| Legacy Gmail | [Workspace](https://support.google.com/a/answer/166852) generally allows 2,000 messages/user per rolling 24 hours (trial 500), with separate recipient limits. [Gmail API](https://developers.google.com/workspace/gmail/api/reference/quota) lists 1.2M units/project/min and 6,000/user/project/min; send costs 100 units, list 5. Thus at most 60 sends/min in isolation, not 5,000/day from one account. Check project exceptions and April 2027 billing changes. [Google OAuth](https://developers.google.com/identity/protocols/oauth2): external Testing refresh tokens generally last seven days for mail scopes; 100 refresh tokens/account/client ID, oldest invalidated on overflow. Reuse authorized desktop access; no known marginal account price assumed. |

[Composio terms](https://composio.dev/terms) prohibit transmitting “any advertising or promotional material” and contain conflicting language on commercial use in the license. Obtain applicable contractual scope before relying on commercial service traffic. Recipient consent or Owner approval alone cannot override provider restrictions. Keep qualification, opt-outs, approval and settlement gates. Pricing is not evidence of permission, deliverability or demand.

## Reproducible 30-day sensitivity

Assume 5,000 stored identities, `A` active every day, `k` model responses per active identity/day, 10,000 input and 1,000 billable output tokens per response with a 1,000-token cap. Count **all** responses including Chief, Workers, helpers and retries. For comparison only, stress the shared tools with one search and one single-recipient nonpromotional service message per active identity/day regardless of `k`. This is not today's sales cadence.

- `N = 30 × A × k`. Model cost `N × $0.0015` for uncached input; reserve `N × $0.00175` for default writes at that cap. A 2,048-token cap instead reserves $0.002274 per attempt. Reservations are not additional charges.
- Instant `= $2 + 30 × A × ($0.008 + $0.002)`. Executions `E = 1 + 30 × 96 + 60 × A` for one inbox purchase, regular polls, searches and sends. Pro base overage `= max(E − 100000, 0) × $0.0003`, before credits or special categories.

| A | k | N | Model / reserve ($) | Instant ($) | E | Pro base overage ($) |
|---:|---:|---:|---:|---:|---:|---:|
| 0 | 0 | 0 | 0 / 0 | 2 | 2,881 | 0 |
| 50 | 1 | 1,500 | 2.25 / 2.625 | 17 | 5,881 | 0 |
| 500 | 10 | 150,000 | 225 / 262.50 | 152 | 32,881 | 0 |
| 5,000 | 1 | 150,000 | 225 / 262.50 | 1,502 | 302,881 | 60.8643 |
| 5,000 | 10 | 1,500,000 | 2,250 / 2,625 | 1,502 | 302,881 | 60.8643 |
| 5,000 | 100 | 15,000,000 | 22,500 / 26,250 | 1,502 | 302,881 | 60.8643 |

With no inbox or polling the idle row is zero metered usage. One inbox per identity instead costs $10,000 upfront and 14.4 million regular polls/month before any work. At ten calls/day, assuming all Pro credits offset eligible usage, illustrative combined cost is `2250 + 29 + max(0, 1502 + 60.8643 − 29) = $3,812.86` rounded. Not a quote or upper bound. At 100 calls/day the model alone exceeds Launch monthly usage despite staying under each agent's $10 cap.

**Burst check:** 5,000 synchronized responses imply 55 million workload tokens plus 5,000 count requests. Evenly spread, the ten-call row averages about 382,000 workload tokens/min, the hundred-call row 3.82 million. These are not provider rate-counter predictions: estimates, count endpoint accounting, concurrent traffic and latency matter. Likewise 5,000 simultaneous searches and sends consume 10,000 executions before session overhead. At five inbound items per ordinary poll, one shared inbox processes at most 480 items/day on that schedule. Test backlog before promising support.

**Day 26:** use actual active identity-days instead of `30 × A`. Reaching 5,000 only on day 26 gives 25,000 identity-days for days 26–30 if all stay active, plus earlier work and launch reviews. Nothing here substantiates AUD 10 million in receipts or a payout. Protect Owner payouts and existing commitments first, then reserve the worst permitted next action against the remaining fleet mandate, business and provider limits together. Include FX, taxes, platform fees and pending effects. Block on unknown cost or authority; reconcile ambiguous attempts before any replay.

## Evidence still needed

Public documentation and pinned source only. Recalculated all six rows offline; no credentials, purchases, customer actions or live quota tests. Before treating any row as feasible, establish:

1. Which actual account limits, model access, cache settings and count-endpoint treatment apply? What are measured token distributions, helper fan-out, review volume and peak arrival rates per completed order?
2. Which commercial uses, storage rights, managed mailbox limits and platform charge categories apply in writing? Can inbox renewal, expiry recovery and inbound capacity meet the service promise?
3. What settled AUD remains after payouts, liabilities, FX and non-provider costs? How many active identity-days does that fund under the approved mandate?
