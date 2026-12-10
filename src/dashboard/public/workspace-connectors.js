import { badge, button, el, get, link, localTime, primary } from "./workspace-ui.js";

export const braveConnectionPath = "/work?view=sales#brave-connection";
export const braveStatusLabel = state => ({
  connected: "Connected", disconnected: "Disconnected", unavailable: "Unavailable", unverified: "Unverified",
})[state] ?? "Unavailable";

export function braveConnectionDetails(connection, stale = false) {
  const label = stale ? "Status unavailable" : braveStatusLabel(connection.state);
  const daily = connection.salesDiscovery;
  return [
    el("div", "ws-section-head", el("strong", "", "Brave Search"), badge(label, stale ? "warn" : connection.state === "connected" ? "success" : "warn")),
    el("p", "ws-meta", connection.detail + (connection.checkedAt ? ` Last ${connection.operation}: ${localTime(connection.checkedAt)}.` : "")),
    el("p", "ws-meta", "Fleet-wide public web search connection. Ordinary agent research is not available yet."),
    el("p", "ws-meta", daily.selected
      ? `Chief of Staff sales discovery: ${connection.permissions.salesDiscovery ? "Enabled" : "Not enabled"}. ${daily.available} of ${daily.dailyLimit} local requests available today (UTC); ${daily.claimedToday} daily slot claimed.`
      : "Business tools handles sales discovery. Brave Search is not selected for sales."),
    el("p", "ws-meta", "Brave account quota and billing are not reported here."),
  ];
}

export function braveConnectionPanel(initial, onUpdate = () => {}) {
  let connection = initial;
  const details = el("div", "ws-stack-small", ...braveConnectionDetails(connection));
  const input = el("input");
  input.type = "password"; input.maxLength = 512; input.autocomplete = "off"; input.spellcheck = false;
  input.dataset.connectorSecret = "";
  const approved = el("input");
  approved.type = "checkbox";
  const status = el("p", "ws-meta"); status.setAttribute("role", "status");
  const check = button(connection.configured ? "Reconnect Brave Search" : "Check and save Brave Search", async () => {
    if (!input.value.trim() && !connection.configured) { status.textContent = "Enter a Brave Search API key."; input.focus(); return; }
    if (!approved.checked) { status.textContent = "Confirm the connection check before continuing."; approved.focus(); return; }
    const candidate = input.value;
    input.value = ""; approved.checked = false;
    check.disabled = input.disabled = approved.disabled = true;
    status.textContent = "Checking Brave Search…";
    try {
      const result = await get("/api/connectors", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "connect-brave", key: candidate, approved: true }), signal: AbortSignal.timeout(25_000) });
      connection = result.brave;
      details.replaceChildren(...braveConnectionDetails(connection));
      check.textContent = connection.configured ? "Reconnect Brave Search" : "Check and save Brave Search";
      status.textContent = result.attempt.detail + (result.keptPrior ? " Your previous key has been kept." : "");
      onUpdate(connection);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      check.disabled = input.disabled = approved.disabled = false;
    }
  }, primary);
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      check.click();
    }
  });
  const provider = link("Create or manage a Brave Search API key", "https://brave.com/search/api/");
  provider.target = "_blank"; provider.rel = "noopener noreferrer";
  return el("div", "ws-panel ws-stack-small", details,
    el("p", "", provider),
    el("label", "ws-stack-small", "Brave Search API key", input),
    el("p", "ws-meta", "If a key is already saved, leave the field empty to check it again. The key is saved privately and shared across the fleet."),
    el("label", "payment-check", approved, "I approve one connection-check request, which may be billed by Brave."),
    check, status);
}
