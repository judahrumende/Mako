import { createServer, request as forwardRequest, type IncomingHttpHeaders } from "node:http";


// The gateway is loopback-only. A private TLS proxy must preserve the public
// Host header. The dashboard remains the authority for every request.
export function createDashboardGateway(origin: string, dashboardPort: number) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password)
    throw Error("A canonical HTTPS origin is required.");
  if (!Number.isInteger(dashboardPort) || dashboardPort < 1 || dashboardPort > 65535)
    throw Error("Invalid dashboard port.");
  const host = new URL(origin).host;
  const localHost = `127.0.0.1:${dashboardPort}`;
  return createServer((req, res) => {
    const path = req.url ?? "";
    if (req.headers.host !== host || !path.startsWith("/") || path.startsWith("//") ||
        /[\r\n\\]/.test(path) || (req.headers.origin !== undefined && req.headers.origin !== origin) ||
        (!["GET", "HEAD"].includes(req.method ?? "") && req.headers.origin !== origin) ||
        req.headers["sec-fetch-site"] === "cross-site") {
      res.writeHead(403).end("Private workspace access required.");
      return;
    }
    // Never expose an installation whose Owner gate has not been linked.
    const probe = forwardRequest({ hostname: "127.0.0.1", port: dashboardPort,
      path: "/api/owner/devices", method: "GET", headers: { host: localHost } }, check => {
      check.resume();
      if (check.statusCode !== 401) {
        res.writeHead(503).end("Link the local Mako Owner account before opening the private web dashboard.");
        return;
      }
      if (res.destroyed) return;
      const headers: IncomingHttpHeaders = { ...req.headers, host: localHost };
      delete headers.connection;
      delete headers["x-forwarded-host"];
      delete headers["x-forwarded-proto"];
      delete headers["x-forwarded-for"];
      delete headers["x-workspace-id"];
      if (req.headers["x-workspace-id"]) { res.writeHead(403).end(); return; }
      if (req.headers.origin) headers.origin = `http://${localHost}`;
      const upstream = forwardRequest({ hostname: "127.0.0.1", port: dashboardPort,
        path, method: req.method, headers }, reply => {
        const out = { ...reply.headers };
        if (out.location?.startsWith(`http://${localHost}/`))
          out.location = origin + out.location.slice(`http://${localHost}`.length);
        if (out["set-cookie"]) out["set-cookie"] = out["set-cookie"].map(cookie =>
          /;\s*secure(?:;|$)/i.test(cookie) ? cookie : cookie + "; Secure");
        res.writeHead(reply.statusCode ?? 502, out);
        reply.pipe(res);
      });
      upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      res.once("close", () => upstream.destroy());
      req.pipe(upstream);
    });
    probe.on("error", () => { if (!res.headersSent) res.writeHead(503); res.end("Mako is unavailable."); });
    probe.end();
  });
}
