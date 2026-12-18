import { createServer } from "node:http";
import { connectionRoutes } from "./dashboard/connection-routes.js";
import { withHostReconnect } from "./host-authority.js";

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Reconnect Archipelago</title>
<body><main><h1>Reconnect this host</h1><p>Connect the required AI services before activating execution.</p>
<form id="api"><label>OpenAI API key <input type="password" autocomplete="off" required></label>
<button>Verify and save</button></form><p><button id="chat">Sign in with ChatGPT</button></p><p role="status" id="status"></p>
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
</script></main></body></html>`;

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
          "X-Content-Type-Options": "nosniff" }).end(page);
        return;
      }
      if (!["/api/openai", "/api/chatgpt", "/api/chatgpt/sign-in", "/auth/callback"].includes(pathname) ||
          await connectionRoutes({ request, response, pathname, searchParams }) === false) {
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
