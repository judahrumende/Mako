// A separate, receive-only connection. Never reuse the fleet sales account.
export const hostedOrigin = "https://api.agentmail.to";
const limit = 3;
type Request = (path: string, method?: string, body?: object) => Promise<unknown>;
type Mailbox = { inbox_id: string; email: string; client_id?: string; status?: string };

function address(value: unknown): string {
  if (typeof value !== "string" || /[\r\n]/.test(value)) return "";
  const email = (value.match(/^[^<>]*<([^<>]+)>$/)?.[1] ?? value).toLowerCase();
  return /^[^<>\s@]+@[^<>\s@]+$/.test(email) ? email : "";
}

export function hostedInboxes(request: Request) {
  async function list() {
    const page = await request("/v0/inboxes?limit=4") as { inboxes: Mailbox[]; next_page_token?: string };
    if (!Array.isArray(page?.inboxes) || page.next_page_token || page.inboxes.length > limit ||
      page.inboxes.some(box => !box.inbox_id || !address(box.email))) throw Error("Check the free inbox allowance.");
    return page.inboxes;
  }
  function owned(boxes: Mailbox[], username: string) {
    return boxes.find(box => box.client_id === username && box.email === username + "@agentmail.to" &&
      box.status !== "deactivated" && typeof box.inbox_id === "string" && box.inbox_id.length > 0);
  }
  async function check(existing: string[]) {
    const boxes = await list();
    if (existing.some(name => !owned(boxes, name))) throw Error("The saved inbox is outside this connection.");
    return { domain: "agentmail.to", outbound: false, inboxLimit: limit, dailyLimit: 0 };
  }
  async function ensure(username: string) {
    const boxes = await list();
    let box = owned(boxes, username);
    if (!box) {
      if (boxes.length >= limit || boxes.some(item => item.client_id === username)) throw Error("Hosted inbox unavailable.");
      const created = await request("/v0/inboxes", "POST", { username, client_id: username, domain: "agentmail.to" });
      box = owned([created as Mailbox], username);
    }
    if (!box) throw Error("Hosted inbox identity could not be verified.");
    return { username, email: box.email };
  }
  async function messages(username: string, cursor: string | null, seen: (id: string) => boolean) {
    const box = owned(await list(), username);
    if (!box) throw Error("Hosted inbox unavailable.");
    const path = "/v0/inboxes/" + encodeURIComponent(box.inbox_id) + "/messages";
    const query = new URLSearchParams({ limit: "20" });
    if (cursor && cursor !== "-") query.set("page_token", cursor);
    type Header = { inbox_id: string; message_id: string; labels?: string[] };
    const page = await request(path + "?" + query) as { messages: Header[]; next_page_token?: string };
    if (!Array.isArray(page?.messages) || page.messages.length > 20) throw Error("Invalid inbox page.");
    const messages = [];
    for (const header of [...page.messages].reverse()) {
      if (header.inbox_id !== box.inbox_id || header.labels?.some(label => ["spam","sent","trash"].includes(label)) ||
        typeof header.message_id !== "string" || !header.message_id || header.message_id.length > 256 ||
        [".",".."].includes(header.message_id) || seen(header.message_id)) continue;
      const m = await request(path + "/" + encodeURIComponent(header.message_id)) as Header &
        { from: string; to: string[]; subject?: string; text?: string };
      if (m.inbox_id !== box.inbox_id || m.message_id !== header.message_id || !address(m.from) ||
        !Array.isArray(m.to) || !m.to.some(to => address(to) === box.email)) continue;
      messages.push({ id: m.message_id, to: box.email, from: address(m.from), subject: m.subject || "(No subject)", text: m.text });
    }
    return { messages, cursor: page.next_page_token || "-", more: !!page.next_page_token };
  }
  return { check, ensure, messages };
}
