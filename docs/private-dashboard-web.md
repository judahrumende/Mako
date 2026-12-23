# Private dashboard on the web

The Mac app displays the local Mako dashboard. The private gateway serves
that same dashboard and its live records through an HTTPS reverse proxy.

Run the dashboard with its Owner account linked. Under Node 22, set
`MAKO_DASHBOARD_WEB_ORIGIN` to the exact private HTTPS origin, then run
`node --import tsx scripts/private-dashboard-web.mjs` in a second terminal.
The default dashboard port is 4173 and gateway port is 4181. Override them
with `PORT` and `MAKO_DASHBOARD_WEB_PORT` respectively.

Configure a private TLS reverse proxy to 127.0.0.1:4181 that preserves the
original Host header. Tailscale Serve can provide private HTTPS on a dedicated
port. Keep Funnel disabled. Include the port in the origin when applicable.
Sign in through the dashboard and complete Owner verification. The Mac and
dashboard must remain running.

The gateway rejects requests from other origins and refuses access when the
local Owner gate is absent. Native-only actions and loopback OAuth callbacks
can still require the Mac. The public Vercel landing page remains separate.
