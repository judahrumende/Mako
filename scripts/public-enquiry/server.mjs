import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";

const [offer] = await once(process, "message");
const mime = { ".png": "image/png", ".woff2": "font/woff2", ".js": "text/javascript", ".css": "text/css" };
const assets = new Map(process.argv.slice(2).map(file => {
  const route = file.includes("/design-system/") ? file.slice(file.lastIndexOf("/design-system/")) : `/${basename(file)}`;
  return [route, { mime: mime[extname(file)], content: readFileSync(file) }];
}));
const price = cents => cents === null ? "Absent" : (cents / 100).toFixed(2);
const rows = offer.sample.changes.map(({ sku, beforeCents, afterCents }) =>
  `<tr><th scope="row">${sku}</th><td>${price(beforeCents)}</td><td>${price(afterCents)}</td></tr>`).join("");
const page = `<!doctype html>
<html lang="en-AU" class="ac-scope"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="Compare two supplier CSV price lists and review changed, new and missing items.">
<title>Supplier price audit | Archipelago</title>
<link rel="stylesheet" href="/workspace-theme.css">
<link rel="stylesheet" href="/workspace-library.css">
<link rel="stylesheet" href="/site.css">
<script type="module" src="/site.js"></script></head>
<body><main>
<header>Archipelago · Local preview</header>
<h1>What changed in your supplier’s price list?</h1>
<p>For distributors comparing two USD exports. Check price changes, new items and missing SKUs before your next order.</p>
<p><strong>AUD $${price(offer.amountCents)}</strong> per audit · Estimated two business days after settlement and file checks.</p>
<a href="#quote">Request a quote</a>
<table><caption>${offer.sample.label} · USD per unit</caption>
<thead><tr><th>SKU</th><th>Before</th><th>After</th></tr></thead><tbody>${rows}</tbody></table>
<h2>How it works</h2>
<p>Request a quote, check the terms and agree separately. We check both files before invoicing and deliver a JSON report after payment clears.</p>
<details><summary>What files can I send?</summary><div><div><p>Two approved CSV files for one supplier. Share them only through secure intake, never on this form.</p></div></div></details>
<details><summary>Does a request place an order?</summary><div><div><p>No. This preview sends no email and takes no payment.</p></div></div></details>
<details><summary>Price and terms</summary><div><div>
${offer.text.split("\n").map(line => `<p>${line}</p>`).join("")}
</div></div></details>
<h2 id="quote">Request a quote</h2>
<form method="post" action="/enquiries" autocomplete="off">
<input type="hidden" name="revision" value="${offer.revision}">
<label>Organisation<input name="organization" required maxlength="120"></label>
<label>Email address<input name="email" type="email" required maxlength="254"></label>
<label><input type="checkbox" name="contact" value="email" required> I request one quote by email from Archipelago. No reminders or marketing.</label>
<p>We store your organisation, email and request locally for review. Use test details only.</p>
<p role="alert" hidden></p>
<button type="submit">Request a quote</button>
</form></main></body></html>`;

const pending = new Map();
let sequence = 0;
const submissions = [];
process.on("message", ({ id, status }) => {
  const res = pending.get(id);
  if (!res) return;
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" }).end(status === 202
    ? "Request received. We only record new, eligible enquiries for review. No email sent or order placed."
    : "Request unavailable. Go back and check your details or try again later.");
});

const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.headers.host !== `127.0.0.1:${req.socket.localPort}`) return res.writeHead(403).end();
  if (req.method === "GET" && req.url === "/") return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page);
  const asset = assets.get(req.url);
  if (req.method === "GET" && asset) return res.writeHead(200, { "Content-Type": asset.mime }).end(asset.content);
  if (req.method === "POST" && req.url === "/enquiries") {
    if (req.headers.origin !== `http://${req.headers.host}`) return res.writeHead(403).end();
    if (req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded") return res.writeHead(415).end();
    const now = Date.now();
    while (submissions[0] <= now - 60_000) submissions.shift();
    if (submissions.length >= 10) return res.writeHead(429, { "Retry-After": "60" }).end("Wait one minute before trying again.");
    submissions.push(now);
    let body = "";
    try {
      for await (const chunk of req) {
        if (body.length + chunk.length > 4096) return res.writeHead(413).end();
        body += chunk;
      }
    } catch {
      return res.writeHead(400).end();
    }
    const id = ++sequence;
    pending.set(id, res);
    res.on("close", () => pending.delete(id));
    process.send({ id, body });
    return;
  }
  res.writeHead(404).end();
});
process.on("disconnect", () => process.exit());
server.listen(0, "127.0.0.1", () => process.send(server.address().port));
