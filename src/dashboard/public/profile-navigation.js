import { keepCommandContext } from "./command-scope.js";
import { chiefPosition, withChiefPosition } from "./command-continuity.js";
import { conversationSelection, conversationUrl, uuid } from "./workspace-conversation.js";

const positionKey = id => `archipelago.profile-return:${id}`;

// Keep the unrelated New chat draft separate from each contextual entry.
// Only a tab-local draft key travels through history and profile return.
export function chiefSelection(params) {
  const selection = conversationSelection(params);
  if (location.pathname !== "/chief" || selection.id || selection.automatic) return selection;
  let draftId = history.state?.chiefDraft;
  try {
    const saved = JSON.parse(sessionStorage.getItem(positionKey("chief-of-staff")));
    if (saved?.profile === profileUrl("chief-of-staff", true) && uuid(saved.draftId)) draftId = saved.draftId;
  } catch {}
  if (!uuid(draftId) && !params.has("contextKind")) return selection;
  draftId = uuid(draftId) ? draftId : crypto.randomUUID();
  history.replaceState({ ...history.state, chiefDraft: draftId }, "");
  return { ...selection, draftId };
}

export function profileUrl(id, inChat = false) {
  const path = `/agents/${encodeURIComponent(id)}/profile`;
  if (!inChat) return path;
  const params = new URLSearchParams(location.search);
  const url = new URL(conversationUrl(path, conversationSelection(params)), location.origin);
  if (location.pathname === "/agents" && id === "chief-of-staff") url.searchParams.set("from", "agents");
  if (params.get("launch") === "1" && location.pathname === "/chief") url.searchParams.set("launch", "1");
  if (id === "chief-of-staff" && location.pathname === "/chief") keepCommandContext(url, params);
  const position = id === "chief-of-staff" && chiefPosition(params);
  return position ? withChiefPosition(url, position) : url.pathname + url.search;
}

export function profileChatUrl(id) {
  const chief = id === "chief-of-staff";
  const params = new URLSearchParams(location.pathname === profileUrl(id) ? location.search : "");
  const selection = conversationSelection(params);
  const base = chief && params.get("from") !== "agents" ? "/chief" : `/agents?bot=${encodeURIComponent(id)}`;
  if (selection.id && !uuid(selection.id)) return conversationUrl(base, { automatic: true });
  const launch = base === "/chief" && params.get("launch") === "1";
  const url = new URL(conversationUrl(launch ? "/chief?launch=1" : base, selection), location.origin);
  if (base === "/chief") keepCommandContext(url, params);
  const position = chief && chiefPosition(params);
  return position ? withChiefPosition(url, position) : url.pathname + url.search;
}

export function trackProfileReturn(id, controller, scroll, turns, syncScrollEdge) {
  const thread = controller.state;
  const key = positionKey(id);
  function position(focus) {
    const top = scroll.getBoundingClientRect().top;
    const anchor = thread.conversation?.messages.find(message => turns.get(message.id)?.node.getBoundingClientRect().bottom > top);
    return {
      profile: profileUrl(id, true), draftId: thread.selection.draftId, focus, top: scroll.scrollTop,
      message: anchor?.id, offset: anchor && turns.get(anchor.id).node.getBoundingClientRect().top - top,
      first: thread.conversation?.messages[0]?.id, count: turns.size,
    };
  }
  const standard = id === "chief-of-staff" && location.pathname === "/chief";
  const readingKey = key + ":reading";
  let lastControl;
  if (standard) document.addEventListener("focusin", event => {
    lastControl = ["chief-message", "chief-command-scope", "chief-scroll"].includes(event.target.id) ? event.target.id : null;
  });
  if (standard) window.addEventListener("pagehide", () => {
    if (!scroll.isConnected || location.pathname !== "/chief") return;
    const active = document.activeElement;
    const snapshot = position(active?.dataset.profileKey);
    snapshot.control = lastControl;
    try { sessionStorage.setItem(readingKey, JSON.stringify(snapshot)); } catch {}
  });
  document.addEventListener("click", event => {
    const link = event.target.closest("a[data-profile-key]");
    if (!link || link.pathname !== profileUrl(id) || event.defaultPrevented) return;
    try { sessionStorage.setItem(key, JSON.stringify(position(link.dataset.profileKey))); } catch {}
  });

  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(key)); } catch {}
  if (standard) try {
    if (!saved || saved.profile !== profileUrl(id, true)) saved = JSON.parse(sessionStorage.getItem(readingKey));
    sessionStorage.removeItem(readingKey);
  } catch {}
  if (!saved || saved.profile !== profileUrl(id, true)) return;
  try { sessionStorage.removeItem(key); } catch {}
  return async () => {
    if (thread.selection.id && !thread.conversation) return;
    const position = saved;
    if (!position || position.profile !== profileUrl(id, true)) return;
    saved = null;
    while (thread.cursor && turns.size <= position.count && !turns.has(position.first)) {
      const cursor = thread.cursor;
      await controller.loadEarlier();
      if (thread.suspended || position.profile !== profileUrl(id, true)) return;
      if (thread.cursor === cursor) break;
    }
    const anchor = turns.get(position.message)?.node;
    // A previous pixel offset can land below the terms when text size or
    // review layout changes. Reopen that review at its heading.
    const review = anchor?.querySelector(".command-review");
    if (review) scroll.scrollTop += review.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 12;
    else if (anchor) scroll.scrollTop += anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top - position.offset;
    else scroll.scrollTop = position.top;
    syncScrollEdge();
    if (!position.focus && !position.control) return;
    const target = document.getElementById(position.control) ?? [...document.querySelectorAll("a[data-profile-key]")].find(link =>
      link.dataset.profileKey === position.focus && link.getClientRects().length);
    const focus = target ?? document.querySelector(".agents-work-tabs [data-profile-key], #chief-card-open") ?? scroll;
    focus.focus({ preventScroll: true });
    if (focus.getAttribute("role") === "tab") focus.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
}
