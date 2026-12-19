# Commercial launch clock

The portfolio shares one immutable launch timestamp in the existing commercial
operation store. The Owner must have enabled commercial reviews with the
current receiving account and spending policy. A saved seller identity,
receiving account, connected sales inbox, deliverable offer and active approved
acquisition test are also required. Partner and buyer-request discovery require
an enabled search connection. The authorized start and the running scheduler
check readiness. Read-only dashboard requests, practice and page views cannot
start the clock.

The clock records the authorizing operation revision. Database triggers reject
updates and deletions. Pausing, resuming, changing an offer or adding a Business
does not change the timestamp. The original operation launch and its separate
Owner payout history remain intact. An older operation record alone cannot
prove when all readiness conditions first held, so an unrecorded Commercial
launch starts at the first observed authorized readiness check.

GET `/api/commercial-operation/clock` and the commercial settings panel expose
the launch and all five USD targets with UTC deadlines. Day 7 is 168 elapsed
hours. The other deadlines use 24-hour days. A deadline is due at its exact
timestamp and elapsed afterwards. This projection supplies targets and time
only. Verified customer payment totals and currency conversion require their
own settlement evidence. Owner payouts remain a separate measure.
