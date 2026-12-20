# Commercial decision reviews

The commercial scheduler records reviews at 6 and 12 hours for access, 24
hours for exposure, 48 hours for results and cost, and 72 hours for allocation.
It records a daily review from the immutable commercial launch. A server
restart preserves the launch and the existing reports. A missed checkpoint is
recorded at the actual observation time with its scheduled time and delay.

Open **Settings → Commercial operations → Chief decision reports** to inspect
the latest report and its history. The local read endpoint is
`GET /api/commercial-operation/decisions`. The report combines the portfolio
scoreboard, the scoped Business funnel and the customer payment ledger.
Customer USD receipts, AUD activity, refunds, bank evidence and pending orders
remain separate. The accepted USD pipeline is a conditional gross ceiling on
those orders alone. It does not establish future demand or settlement capacity.

The unconditional future receipt floor is zero. The conditional estimate uses
the lowest observed net receipt total across at least two complete elapsed
days with precise payment times. It assumes those conditions can repeat.
Date-only payments cannot establish daily repeatability. The report identifies
missing evidence and proposes checking a single accepted order through
settlement and delivery as a counterexample. An unverified future capacity
ceiling remains unknown. The historical deadline results remain in the
scoreboard after a miss or recovery.

A Business receives at most one experiment per UTC day. A channel test
selects one already eligible alternative source for that day, retaining the
existing permission, quota and cost checks. Message and next-step tests
change one factual sentence in newly prepared proposals. Existing drafts
and accepted terms remain pinned. Payment, refund and offer reviews inspect
recorded evidence. Changes to binding terms still require the existing
approval. A new refund or delivery problem stops the day's experiment.
Failed delivery places a Business-scoped hold on new offers until the
affected order is reviewed and transmitted or reversed. Existing obligations
continue through the normal settlement and fulfilment checks.

Comparisons retain stage counts, costs and the prior observation. The
minimum of ten eligible exposures is a screening heuristic. Lower exposure
is inconclusive, and even higher counts do not establish causality without
comparable source and effort. No experiment grants sending, spending,
publication or payment authority. The isolated tests do not establish live
buyer demand or a verified future settlement limit.
