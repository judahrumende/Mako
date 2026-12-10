---
version: 1
slug: "src-dashboard-index-html"
primary_target: "src/dashboard/index.html"
related_targets: []
---

## Scope and mode

Local browser portfolio demo. Operate.

## Audience and job

The portfolio owner checks separate agents, their current work, money in, money out, and chooses one agent to inspect.

## Content and constraints

Use synthetic, clearly labeled demo data. Show no actual agents, payments, or earnings. Keep the demo local and dependency-free. Never provision an agent or call a funding API.

## Direction contract

THESIS: A small archipelago makes independent agent projects visible at once, unlike a generic grid of equal metric cards.
OWN-WORLD: Deep blue water, a pale sand perimeter, layered green land, hand-drawn roads, timber work sheds, and clear ink labels.
STORY: The owner scans the whole portfolio, sees each project’s state, then selects an island to inspect its work and sample ledger.
FIRST VIEWPORT: At 1440px, a slim top bar holds the product name, demo label, and New agent action. The left two thirds show the full archipelago with clickable project markers. A right ledger panel shows portfolio totals and selected-agent details. At 390px the map becomes a horizontally browsable island strip, followed by the selected project and ledger.
FORM: Island portfolio map, user-pinned by the supplied screenshot; seed key fdd068a1. The reference overrides the dealt composition.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved decisions

The demo uses sample data and local browser state only. Real provisioning, credentials, budget enforcement, payment verification, and agent isolation remain out of scope.
