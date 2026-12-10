---
version: 1
slug: "src-dashboard-public-home-html"
primary_target: "src/dashboard/public/home.html"
related_targets: ["src/dashboard/public/agent.html"]
---

## Scope and mode

Local agent fleet dashboard and setup. Operate.

## Audience and job

The portfolio owner checks real local agents, their provider readiness, job state, and actual token usage, then creates or opens an agent.

## Content and constraints

Use local agent configuration, job state, and provider usage only. Never mix synthetic finance data with real agents. Keep API keys private and do not imply that free provider quotas guarantee a monthly token allowance. The NVIDIA hosted endpoint is evaluation only.

## Direction contract

THESIS: An open cloud office leads into one operations sheet.
OWN-WORLD: Fixed blue sky, midnight masthead, warm paper, berry controls, and ruled divisions.
STORY: Find an agent in the office, scan fleet totals, then open the directory or review financial records.
FIRST VIEWPORT: The title and desks sit directly against the sky. A full-width Fleet Radar strip starts the operations sheet. Create agent sits in the masthead.
FORM: An outdoor office above a ruled operations sheet, candidate 4, seed `6468bab9`. Paging trades one set of five desks for the next without moving the sky.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved decisions

No monthly application token cap. New agents use Groq, then Google, then NVIDIA. Groq still requires explicit paid runtime enablement. Agent workers do not start automatically during setup.
