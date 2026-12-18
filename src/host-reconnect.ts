import { createServer } from "node:http";
import { connectionRoutes } from "./dashboard/connection-routes.js";
import { hostIdentity, withHostReconnect } from "./host-authority.js";
import { sameLocalOrigin, readJsonBody, sendJson } from "./dashboard/dashboard-http.js";
import { withReconnectSalesLock } from "./dispatch-lock.js";
import { fleetDirectory } from "./fleet-paths.js";
import { beginMailSignIn, completeMailSignIn } from "./sales-mail.js";
import { reconnectBraveSearch } from "./integrations/brave-search.js";
import { reconnectBusinessSales } from "./integrations/business-sales.js";
import { reconnectHostAgentInbox } from "./integrations/agent-mail.js";
import { checkpointHostBusinessReconnect, checkpointHostServiceReconnect } from "./host-handover.js";

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Reconnect Archipelago</title>
<body><main><h1>Reconnect this host</h1><p>Verify the original services before activating execution. The fleet remains paused.</p>
<form id="api"><label>OpenAI API key <input type="password" autocomplete="off" required></label>
<button>Verify and save</button></form><p><button id="chat">Sign in with ChatGPT</button></p><p role="status" id="status"></p>
<form id="gmail"><h2>Gmail</h2><label>Google desktop client ID <input name="clientId" required></label>
<label>Google desktop client secret <input name="clientSecret" type="password" required autocomplete="off"></label>
<button>Sign in to the original mailbox</button></form>
<form id="brave"><h2>Brave Search</h2><label>Original API key <input name="key" type="password" required autocomplete="off"></label>
<label><input name="approved" type="checkbox" required> Approve one potentially billable search check</label><button>Verify search</button></form>
<form id="agent-inboxes"><h2>Agent inboxes</h2><label>Original provider token <input name="key" type="password" required autocomplete="off"></label>
<label><input name="approved" type="checkbox" required> Approve provider verification</label><button>Verify inboxes</button></form>
<form id="business"><h2>Business tools</h2><label>Original Composio project key <input name="key" type="password" required autocomplete="off"></label>
<label><input name="approved" type="checkbox" required> Approve a search check within the saved allowance. Inbox verification may also incur provider charges.</label><button>Verify tools</button></form>
<script>
const status = document.getElementById('status');
document.getElementById('api').onsubmit = async event => {
  event.preventDefault(); const input = event.target.querySelector('input');
  try { const response = await fetch('/api/openai', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({key:input.value})});
  input.value = ''; status.textContent = response.ok ? 'OpenAI verified.' : 'OpenAI verification failed.'; }
  catch { input.value = ''; status.textContent = 'Connection failed.'; }
};
document.getElementById('chat').onclick = async () => {
  try { const response = await fetch('/api/chatgpt/sign-in', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({returnPath:'/settings'})});
  const data = await response.json(); if (response.ok && data.url) location.href = data.url;
  else status.textContent = 'Could not start sign-in.'; } catch { status.textContent = 'Sign-in failed.'; }
};
for (const service of ['gmail', 'brave', 'business', 'agent-inboxes']) {
  document.getElementById(service).onsubmit = async event => {
    event.preventDefault(); const form = event.target, data = Object.fromEntries(new FormData(form));
    if (service !== 'gmail') data.approved = Boolean(data.approved);
    try {
      const response = await fetch('/reconnect/' + service, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)});
      const result = await response.json(); form.reset();
      if (response.ok && result.url) location.href = result.url;
      else status.textContent = response.ok ? 'Connection verified.' : 'Verification failed. Review the original identity and allowance.';
    } catch { form.reset(); status.textContent = 'Connection failed.'; }
  };
}
const outcome = new URLSearchParams(location.search).get('gmail');
if (outcome) status.textContent = outcome === 'connected' ? 'Gmail verified.' : 'Gmail verification failed. Use the original mailbox.';
</script></main></body></html>`;

function relevantPage() {
  const required = (hostIdentity() as (ReturnType<typeof hostIdentity> & { requiredServices?: string[] }))?.requiredServices ?? [];
  let html = page;
  const sections = { api: ["openai"], chat: ["chatgpt"], gmail: ["gmail"], brave: ["brave"], business: ["tavily", "agentmail"], "agent-inboxes": ["agent-inboxes"] };
  for (const [id, services] of Object.entries(sections)) {
    if (!services.some(service => required.includes(service))) {
      html = html.replace('id="' + id + '"', 'hidden id="' + id + '"');
    }
  }
  return html;
}

export async function startHostReconnect() {
  // Validate before listening and on every request. This server has no
  // dashboard, job, connector spending or dispatch routes.
  await withHostReconnect(async () => {});
  const server = createServer((request, response) => {
    const host = request.headers.host ?? "";
    if (!/^127\.0\.0\.1:\d+$/.test(host)) { response.writeHead(403).end(); return; }
    const { pathname, searchParams } = new URL(request.url ?? "/", `http://${host}`);
    void withHostReconnect(async () => {
      if ((pathname === "/" || pathname === "/settings") && request.method === "GET") {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" }).end(relevantPage());
        return;
      }
      if (pathname === "/auth/gmail/callback" && request.method === "GET") {
        const result = await checkpointHostServiceReconnect("gmail", () =>
          withReconnectSalesLock(fleetDirectory(), () => completeMailSignIn(searchParams)));
        if (!result) throw new Error("Connection busy.");
        response.writeHead(303, { Location: "/settings?gmail=" + (result.includes("gmail=connected") ? "connected" : "failed") }).end();
        return;
      }
      if (["/reconnect/gmail", "/reconnect/brave", "/reconnect/business", "/reconnect/agent-inboxes"].includes(pathname) && request.method === "POST") {
        if (!sameLocalOrigin(request)) { sendJson(response, 403, { error: "Local origin required." }); return; }
        try {
          const body = await readJsonBody(request, 4096) as Record<string, unknown>;
          const result = await withReconnectSalesLock(fleetDirectory(), async lease => {
            if (pathname === "/reconnect/gmail") {
              if (typeof body.clientId !== "string" || typeof body.clientSecret !== "string") throw new Error("Invalid client.");
              return { url: beginMailSignIn("http://" + host, body.clientId.trim(), body.clientSecret.trim()) };
            }
            if (typeof body.key !== "string" || body.key.length > 1024) throw new Error("Invalid key.");
            if (pathname === "/reconnect/agent-inboxes") await checkpointHostServiceReconnect("agent-inboxes", () => reconnectHostAgentInbox(body.key as string, body.approved === true));
            else if (pathname === "/reconnect/brave") await checkpointHostServiceReconnect("brave", () => reconnectBraveSearch(lease, body.key, body.approved));
            else await checkpointHostBusinessReconnect(() => reconnectBusinessSales(lease, body.key as string, body.approved === true));
            return { verified: true };
          });
          if (!result) throw new Error("Connection busy.");
          sendJson(response, 200, result);
        } catch { sendJson(response, 400, { error: "Connection could not be verified." }); }
        return;
      }
      const handle = () => connectionRoutes({ request, response, pathname, searchParams });
      const service = pathname === "/api/openai" && request.method === "POST" ? "openai"
        : pathname === "/auth/callback" ? "chatgpt" : undefined;
      if (!["/api/openai", "/api/chatgpt", "/api/chatgpt/sign-in", "/auth/callback"].includes(pathname) ||
          (service ? await checkpointHostServiceReconnect(service, handle) : await handle()) === false) {
        response.writeHead(404).end();
      }
    }).catch(() => { if (!response.headersSent) response.writeHead(403); response.end(); });
  });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") console.log(`Reconnect at http://127.0.0.1:${address.port}`);
  });
  return server;
}
