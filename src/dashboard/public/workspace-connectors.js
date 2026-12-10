import { badge, button, el, get, link, localTime, primary } from "./workspace-ui.js";

export const braveConnectionPath = "/work?view=sales#brave-connection";
export const gmailConnectionPath = "/work?view=sales#gmail-connection";
export const braveStatusLabel = state => ({
  connected: "Connected", disconnected: "Disconnected", unavailable: "Unavailable", unverified: "Unverified",
})[state] ?? "Unavailable";

export function braveConnectionDetails(connection, stale = false) {
  const label = stale ? "Status unavailable" : braveStatusLabel(connection.state);
  const daily = connection.salesDiscovery;
  const research = connection.ordinaryResearch;
  return [
    el("div", "ws-section-head", el("strong", "", "Brave Search"), badge(label, stale ? "warn" : connection.state === "connected" ? "success" : "warn")),
    el("p", "ws-meta", connection.detail + (connection.checkedAt ? ` Last ${connection.operation}: ${localTime(connection.checkedAt)}.` : "")),
    el("p", "ws-meta", "Fleet-wide public web search connection."),
    el("p", "ws-meta", `Ordinary research: ${research.enabled ? "Enabled" : "Not enabled"}. ${research.available} of ${research.dailyLimit} local research requests available today (UTC); ${research.reservedToday} reserved.`),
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
  const enabled = el("input");
  enabled.type = "checkbox"; enabled.checked = connection.ordinaryResearch.enabled;
  const dailyLimit = el("input");
  dailyLimit.type = "number"; dailyLimit.min = "1"; dailyLimit.max = "50"; dailyLimit.step = "1";
  dailyLimit.value = String(connection.ordinaryResearch.dailyLimit);
  let researchDirty = false;
  enabled.addEventListener("change", () => { researchDirty = true; });
  dailyLimit.addEventListener("input", () => { researchDirty = true; });
  const researchStatus = el("p", "ws-meta"); researchStatus.setAttribute("role", "status");
  const saveResearch = button("Save research allowance", async () => {
    if (!dailyLimit.checkValidity() || !dailyLimit.value) { dailyLimit.reportValidity(); return; }
    saveResearch.disabled = enabled.disabled = dailyLimit.disabled = true;
    try {
      const result = await get("/api/connectors", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save-research", enabled: enabled.checked, dailyLimit: Number(dailyLimit.value) }) });
      researchDirty = false;
      updateConnection(result.brave);
      researchStatus.textContent = "Research allowance saved.";
      onUpdate(connection);
    } catch (error) { researchStatus.textContent = error.message; }
    finally { saveResearch.disabled = enabled.disabled = dailyLimit.disabled = false; }
  }, "ac-button");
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
      updateConnection(result.brave);
      status.textContent = result.attempt.detail + (result.keptPrior ? " Your previous key has been kept." : "");
      onUpdate(connection);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      check.disabled = input.disabled = approved.disabled = false;
    }
  }, primary);
  function updateConnection(next) {
    if (JSON.stringify(connection) === JSON.stringify(next)) return;
    if (!check.disabled && (connection.state !== next.state || connection.checkedAt !== next.checkedAt)) status.textContent = "";
    connection = next;
    details.replaceChildren(...braveConnectionDetails(connection));
    check.textContent = connection.configured ? "Reconnect Brave Search" : "Check and save Brave Search";
    if (!researchDirty && !saveResearch.disabled) {
      enabled.checked = connection.ordinaryResearch.enabled;
      dailyLimit.value = String(connection.ordinaryResearch.dailyLimit);
    }
  }
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      check.click();
    }
  });
  const provider = link("Create or manage a Brave Search API key", "https://brave.com/search/api/");
  provider.target = "_blank"; provider.rel = "noopener noreferrer";
  const panel = el("div", "ws-panel ws-stack-small", details,
    el("p", "", provider),
    el("label", "ws-stack-small", "Brave Search API key", input),
    el("p", "ws-meta", "If a key is already saved, leave the field empty to check it again. The key is saved privately and shared across the fleet."),
    el("label", "payment-check", approved, "I approve one connection-check request, which may be billed by Brave."),
    check, status,
    el("div", "ws-stack-small", el("strong", "", "Ordinary research allowance"),
      el("p", "ws-meta", "Enable billable public research for authorized conversation work. Each request, including an unconfirmed or failed one, reserves a daily slot. This local limit is separate from sales discovery and Brave billing."),
      el("label", "payment-check", enabled, "Enable ordinary research for the fleet"),
      el("label", "ws-stack-small", "Daily research request limit", dailyLimit),
      saveResearch, researchStatus));
  return Object.assign(panel, { updateConnection });
}

export const gmailStatusLabel = state => ({
  connected: "Connected", disconnected: "Disconnected", expired: "Expired",
  unavailable: "Unavailable", unverified: "Unverified",
})[state] ?? "Unavailable";

export function gmailConnectionDetails(connection, stale = false) {
  return [
    el("div", "ws-section-head", el("strong", "", "Gmail"),
      badge(stale ? "Status unavailable" : gmailStatusLabel(connection.state),
        !stale && connection.state === "connected" ? "success" : "warn")),
    ...(connection.email ? [el("p", "", connection.email)] : []),
    el("p", "ws-meta", connection.detail + (connection.checkedAt ? ` Last check: ${localTime(connection.checkedAt)}.` : "")),
    el("p", "ws-meta", connection.grantedScopes.length
      ? "Last authorized Google permissions: search and read mail (gmail.readonly), send mail (gmail.send). Drafts are composed locally."
      : "No confirmed Gmail permissions."),
    el("p", "ws-meta", "One mailbox for authorized fleet use. Authorized conversation work can search and read mail and prepare local drafts. Drafts are not sent or uploaded to Gmail. Existing sales and paid report messages still require approval."),
  ];
}

export function gmailReturnNotice() {
  const url = new URL(location.href);
  const message = {
    connected: "Gmail authorization completed.",
    denied: "Gmail authorization was declined. You can continue without changing the saved connection.",
    failed: "Gmail authorization could not be completed. Check the requested permissions and reconnect the same mailbox.",
  }[url.searchParams.get("gmail")];
  if (typeof message !== "string") return "";
  url.searchParams.delete("gmail");
  history.replaceState(history.state, "", url);
  return message;
}

export function gmailConnectionPanel(initial, { destination, notice = "", onUpdate = () => {}, onAuthorize = () => {} }) {
  let connection = initial;
  let pending = false;
  const details = el("div", "ws-stack-small", ...gmailConnectionDetails(connection));
  const clientId = el("input");
  const clientSecret = el("input");
  for (const input of [clientId, clientSecret]) {
    input.type = "password"; input.maxLength = 512; input.autocomplete = "off"; input.spellcheck = false;
    input.dataset.connectorSecret = "";
  }
  const status = el("p", "ws-meta", notice);
  status.setAttribute("role", "status");
  const connectLabel = () => connection.configured ? "Reconnect Gmail" : "Connect Gmail";
  const post = body => get("/api/connectors", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(45_000) });
  const connect = button(connectLabel(), async () => {
    if ((!clientId.value.trim() || !clientSecret.value.trim()) &&
        !(connection.configured && !clientId.value.trim() && !clientSecret.value.trim())) {
      status.textContent = "Enter both Google desktop client details.";
      (clientId.value.trim() ? clientSecret : clientId).focus();
      return;
    }
    const candidate = { clientId: clientId.value, clientSecret: clientSecret.value };
    clientId.value = clientSecret.value = "";
    setPending(true);
    status.textContent = "Opening Google authorization…";
    try {
      const result = await post({ action: "connect-gmail", destination, ...candidate });
      if (onAuthorize() === false) { setPending(false); return; }
      location.assign(result.url);
    } catch (error) {
      status.textContent = error.message;
      setPending(false);
    }
  }, primary);
  const check = button("Check Gmail access", async () => {
    setPending(true);
    status.textContent = "Checking Gmail access…";
    try {
      const result = await post({ action: "check-gmail" });
      updateConnection(result.gmail);
      status.textContent = connection.detail;
      onUpdate(connection);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      setPending(false);
    }
  });
  function setPending(value) {
    pending = value;
    connect.disabled = clientId.disabled = clientSecret.disabled = pending;
    check.disabled = pending || !connection.configured;
  }
  function updateConnection(next) {
    if (JSON.stringify(connection) === JSON.stringify(next)) return;
    if (!pending && (connection.state !== next.state || connection.checkedAt !== next.checkedAt)) status.textContent = "";
    connection = next;
    details.replaceChildren(...gmailConnectionDetails(connection));
    connect.textContent = connectLabel();
    check.disabled = pending || !connection.configured;
  }
  setPending(false);
  for (const input of [clientId, clientSecret]) {
    input.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        connect.click();
      }
    });
  }
  const provider = link("Create a Google desktop OAuth client", "https://console.cloud.google.com/apis/credentials");
  provider.target = "_blank"; provider.rel = "noopener noreferrer";
  const panel = el("div", "ws-panel ws-stack-small", details,
    el("p", "", provider),
    el("p", "ws-meta", "Enable the Gmail API in your Google Cloud project, create a Desktop app OAuth client, and add your account as a test user if required."),
    el("p", "ws-meta", "Google will ask for permission to search, read and send mail. Authorizing the connection does not send any email."),
    el("label", "ws-stack-small", "Google OAuth client ID", clientId),
    el("label", "ws-stack-small", "Google OAuth client secret", clientSecret),
    el("p", "ws-meta", "Use a dedicated business mailbox. Reconnect the same mailbox; leave both fields empty to reuse your saved client. Credentials stay private on this computer."),
    connect, check, status);
  return Object.assign(panel, { updateConnection });
}
