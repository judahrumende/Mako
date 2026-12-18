// Cloudflare Worker gateway. The caller supplies Autopilot's MIME parser.
const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const usernamePattern = /^a-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const hash = async value => new Uint8Array(await crypto.subtle.digest("SHA-256", value));
const hex = bytes => [...bytes].map(x => x.toString(16).padStart(2, "0")).join("");
const encode = value => new TextEncoder().encode(value);
async function authorized(header, secret) {
  if (!secret || !header?.startsWith("Bearer ")) return false;
  const a = await hash(encode(header.slice(7))), b = await hash(encode(secret));
  return a.reduce((diff, byte, index) => diff | (byte ^ b[index]), 0) === 0;
}
function config(env) {
  const domain = String(env.DOMAIN ?? "").toLowerCase();
  const inboxes = Number(env.FREE_INBOX_LIMIT), messagesPerDay = Number(env.FREE_DAILY_LIMIT);
  if (env.FREE_PLAN_CONFIRMED !== "yes" || !domainPattern.test(domain) || !Number.isSafeInteger(inboxes) || inboxes < 1 ||
      !Number.isSafeInteger(messagesPerDay) || messagesPerDay < 1) throw new Error("Invalid gateway configuration.");
  return { domain, inboxes, messagesPerDay };
}

export function createGateway(parseRawEmail) {
  return {
    async fetch(request, env) {
      try {
        if (!await authorized(request.headers.get("Authorization"), env.API_KEY)) return json({ error: "Unauthorized" }, 401);
        const { domain, inboxes, messagesPerDay } = config(env);
        const url = new URL(request.url);
        if (url.pathname === "/v1/connection" && request.method === "GET") {
          const probe = await env.DB.prepare("SELECT received FROM routing_probe WHERE id=1 AND domain=?").bind(domain).first();
          const verified = !!probe && Date.now() - probe.received < 30 * 86400_000;
          return json({ domain, verified, inbound: verified, outbound: Boolean(env.EMAIL && env.VERIFIED_RECIPIENTS), free: { inboxes, messagesPerDay } });
        }
        const sendMatch = /^\/v1\/inboxes\/([^/]+)\/send(?:\/([0-9a-f-]{36}))?$/.exec(url.pathname);
        if (sendMatch && usernamePattern.test(sendMatch[1])) {
          const username = sendMatch[1];
          const inbox = await env.DB.prepare("SELECT email FROM inboxes WHERE username=?").bind(username).first();
          if (!inbox) return json({ error: "Not found" }, 404);
          if (request.method === "GET" && sendMatch[2]) {
            const saved = await env.DB.prepare("SELECT state,receipt FROM sends WHERE username=? AND id=?").bind(username, sendMatch[2]).first();
            return saved ? json(saved) : json({ state: "unknown" }, 404);
          }
          if (request.method !== "POST" || sendMatch[2] || !env.EMAIL || !env.VERIFIED_RECIPIENTS) return json({ error: "Outbound unavailable" }, 403);
          if (Number(request.headers.get("content-length") || 0) > 12000) return json({ error: "Too large" }, 400);
          const raw = await request.text();
          if (raw.length > 12000) return json({ error: "Too large" }, 400);
          const draft = JSON.parse(raw);
          const allowed = String(env.VERIFIED_RECIPIENTS).toLowerCase().split(",").map(x => x.trim());
          if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(draft.id) ||
              !allowed.includes(draft.to) || typeof draft.subject !== "string" || !draft.subject ||
              draft.subject.length > 300 || /[\r\n]/.test(draft.subject) ||
              typeof draft.text !== "string" || !draft.text || draft.text.length > 6000) return json({ error: "Recipient or message not allowed" }, 403);
          const fingerprint = hex(await hash(encode(JSON.stringify([username, draft.to, draft.subject, draft.text]))));
          const day = new Date().toISOString().slice(0, 10);
          const claim = await env.DB.prepare(`INSERT OR IGNORE INTO sends(id,username,digest,day,state)
            SELECT ?,?,?,?,'pending' WHERE (SELECT count(*) FROM sends WHERE day=?) < ?`)
            .bind(draft.id, username, fingerprint, day, day, messagesPerDay).run();
          if (!claim.meta?.changes) {
            const previous = await env.DB.prepare("SELECT username,digest,state,receipt FROM sends WHERE id=?").bind(draft.id).first();
            return previous && previous.username === username && previous.digest === fingerprint
              ? json({ state: previous.state, receipt: previous.receipt }) : json({ error: "Limit or identity conflict" }, 409);
          }
          try {
            const result = await env.EMAIL.send({ from: inbox.email, to: draft.to, subject: draft.subject, text: draft.text });
            if (!result.messageId) return json({ state: "pending" }, 202);
            await env.DB.prepare("UPDATE sends SET state='sent',receipt=? WHERE id=?").bind(result.messageId, draft.id).run();
            return json({ state: "sent", receipt: result.messageId });
          } catch { return json({ state: "pending" }, 202); }
        }
        const match = /^\/v1\/inboxes\/([^/]+)(\/messages)?$/.exec(url.pathname);
        if (!match || !usernamePattern.test(match[1])) return json({ error: "Not found" }, 404);
        const username = match[1], email = username + "@" + domain;
        if (!match[2] && request.method === "PUT") {
          await env.DB.prepare(`INSERT OR IGNORE INTO inboxes(username,email)
            SELECT ?,? WHERE (SELECT count(*) FROM inboxes) < ?`).bind(username, email, inboxes).run();
          const row = await env.DB.prepare("SELECT username,email FROM inboxes WHERE username=?").bind(username).first();
          return row ? json(row) : json({ error: "Inbox limit reached" }, 409);
        }
        if (match[2] && request.method === "GET") {
          const inbox = await env.DB.prepare("SELECT username FROM inboxes WHERE username=?").bind(username).first();
          if (!inbox) return json({ error: "Not found" }, 404);
          const rawAfter = url.searchParams.get("after") ?? "0";
          if (!/^\d{1,15}$/.test(rawAfter)) return json({ error: "Invalid cursor" }, 400);
          const after = Number(rawAfter);
          const result = await env.DB.prepare(`SELECT sequence,id,recipient,sender,subject,body FROM messages
            WHERE username=? AND sequence>? ORDER BY sequence LIMIT 101`).bind(username, after).all();
          const rows = result.results ?? [];
          const page = rows.slice(0, 100);
          return json({ messages: page.map(m => ({ id: m.id, to: m.recipient, from: m.sender, subject: m.subject, text: m.body })),
            cursor: String(page.at(-1)?.sequence ?? after), more: rows.length > 100 });
        }
        return json({ error: "Method not allowed" }, 405);
      } catch { return json({ error: "Gateway unavailable" }, 503); }
    },
    async email(message, env) {
      const { domain, messagesPerDay } = config(env);
      const recipient = message.to.toLowerCase();
      if (recipient === "probe@" + domain) {
        await env.DB.prepare("INSERT OR REPLACE INTO routing_probe(id,domain,received) VALUES (1,?,?)").bind(domain, Date.now()).run();
        return;
      }
      const username = recipient.endsWith("@" + domain) ? recipient.slice(0, -domain.length - 1) : "";
      if (!usernamePattern.test(username) || message.rawSize > 131072) {
        message.setReject("Recipient or message is not supported."); return;
      }
      const inbox = await env.DB.prepare("SELECT username FROM inboxes WHERE username=? AND email=?").bind(username, recipient).first();
      if (!inbox) { message.setReject("Unknown recipient."); return; }
      const raw = await new Response(message.raw).arrayBuffer();
      if (raw.byteLength > 131072) { message.setReject("Message exceeds size limit."); return; }
      const id = hex(await hash(raw));
      const parsed = await parseRawEmail(Buffer.from(raw));
      const sender = String(parsed.from ?? "").toLowerCase().slice(0, 320);
      const subject = String(parsed.subject || "(No subject)").slice(0, 500);
      const body = String(parsed.text ?? "").slice(0, 32000);
      const day = new Date().toISOString().slice(0, 10);
      const result = await env.DB.prepare(`INSERT OR IGNORE INTO messages(id,username,recipient,sender,subject,body,day)
        SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM messages WHERE day=?) < ?`)
        .bind(id, username, recipient, sender || String(message.from).slice(0, 320), subject, body, day, day, messagesPerDay).run();
      if (!result.meta?.changes) {
        const duplicate = await env.DB.prepare("SELECT 1 FROM messages WHERE username=? AND id=?").bind(username, id).first();
        if (!duplicate) message.setReject("Daily mail limit reached.");
      }
    },
  };
}
