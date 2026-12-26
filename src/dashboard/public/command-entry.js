import { link } from "./workspace-ui.js";

function rememberEntry(item) {
  item.addEventListener("click", event => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    history.replaceState({ ...history.state, chiefEntry: { href: item.href, top: item.getBoundingClientRect().top } }, "");
  });
  if (history.state?.chiefEntry?.href === item.href) requestAnimationFrame(() => {
    const entry = history.state?.chiefEntry;
    if (entry?.href !== item.href || !item.getClientRects().length) return;
    history.replaceState({ ...history.state, chiefEntry: null }, "");
    if (document.activeElement !== document.body && document.activeElement !== item) return;
    document.body.scrollTop += item.getBoundingClientRect().top - entry.top;
    item.focus({ preventScroll: true });
  });
  return item;
}

// Never copy the current query, which can include a search, a customer name
// or a draft. Decision IDs can themselves contain merchant-supplied text.
export function askChief(kind, id, agentId) {
  if (!document.querySelector('meta[name="chief-local-commands"]')) return null;
  const query = new URLSearchParams({ new: "1", contextKind: kind, contextId: id });
  if (agentId) query.set("contextAgent", agentId);
  const item = link("Ask Chief", "/chief?" + query, "button button-quiet");
  return kind === "decision" ? item : rememberEntry(item);
}

export function askDecision(kind, id) {
  const item = askChief("decision", "");
  if (!item) return null;
  item.removeAttribute("href");
  item.hidden = true;
  const data = new TextEncoder().encode(String(id));
  crypto.subtle.digest("SHA-256", data).then(bytes => {
    const ref = Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
    item.href = "/chief?" + new URLSearchParams({ new: "1", contextKind: "decision",
      contextId: "ref-" + ref, contextDecisionKind: kind });
    item.hidden = false;
    rememberEntry(item);
  });
  return item;
}

export function withAsk(row, item) {
  if (item) {
    row.classList.add("ws-ask-chief");
    row.append(item);
  }
  return row;
}
