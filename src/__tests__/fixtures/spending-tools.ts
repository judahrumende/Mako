import { tools } from "./business-tools.js";

export function spendingTools(onCall: (name: string) => void, searchCharge: string | null = "0.008",
  onList?: () => Promise<void>): typeof fetch {
  let email = "";
  return async (_url, init) => {
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init.body));
    const response = (result: unknown) => Response.json({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "initialize") return response({
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
    });
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (request.method === "tools/list") {
      await onList?.();
      return response({ tools });
    }
    const name = request.params.name;
    onCall(name);
    if (name === "AGENT_MAIL_CREATE_INBOX") email = `${request.params.arguments.username}@composio.agentmail.to`;
    const charge = name === "TAVILY_SEARCH" ? searchCharge : name === "AGENT_MAIL_CREATE_INBOX" ? "2" : "0";
    const inboxes = [{ inbox_id: `${email}.fixture`, email, deactivate_at: new Date(Date.now() + 86400000).toISOString() }];
    return response({ content: [{ type: "text", text: JSON.stringify({
      successful: true, data: JSON.stringify({ results: [], messages: [], inboxes }),
      ...(charge === null ? {} : { instant_charge: { amount: charge, currency: "USD" } }),
    }) }] });
  };
}
