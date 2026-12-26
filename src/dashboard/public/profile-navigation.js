import { chiefPosition, withChiefPosition } from "./command-continuity.js";
import { conversationSelection, conversationUrl, uuid } from "./workspace-conversation.js";

const positionKey = id => `archipelago.profile-return:${id}`;

export function profileUrl(id, inChat = false) {
  const path = `/agents/${encodeURIComponent(id)}/profile`;
  if (!inChat) return path;
  const params = new URLSearchParams(location.search);
  const url = new URL(conversationUrl(path, conversationSelection(params)), location.origin);
  if (location.pathname === "/agents" && id === "chief-of-staff") url.searchParams.set("from", "agents");
  if (params.get("launch") === "1" && location.pathname === "/chief") url.searchParams.set("launch", "1");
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
  const url = conversationUrl(launch ? "/chief?launch=1" : base, selection);
  const position = chief && chiefPosition(params);
  return position ? withChiefPosition(url, position) : url;
}

export function trackProfileReturn(id, controller, scroll, turns, syncScrollEdge) {
  const thread = controller.state;
  const key = positionKey(id);
  document.addEventListener("click", event => {
    const link = event.target.closest("a[data-profile-key]");
    if (!link || link.pathname !== profileUrl(id) || event.defaultPrevented) return;
    const top = scroll.getBoundingClientRect().top;
    const anchor = thread.conversation?.messages.find(message => turns.get(message.id)?.node.getBoundingClientRect().bottom > top);
    const position = {
      profile: profileUrl(id, true), focus: link.dataset.profileKey, top: scroll.scrollTop,
      message: anchor?.id, offset: anchor && turns.get(anchor.id).node.getBoundingClientRect().top - top,
      first: thread.conversation?.messages[0]?.id, count: turns.size,
    };
    try { sessionStorage.setItem(key, JSON.stringify(position)); } catch {}
  });

  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(key)); } catch {}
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
    if (anchor) scroll.scrollTop += anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top - position.offset;
    else scroll.scrollTop = position.top;
    syncScrollEdge();
    const target = [...document.querySelectorAll("a[data-profile-key]")].find(link =>
      link.dataset.profileKey === position.focus && link.getClientRects().length);
    const focus = target ?? document.querySelector(".agents-work-tabs [data-profile-key], #chief-card-open") ?? scroll;
    focus.focus({ preventScroll: true });
    if (focus.getAttribute("role") === "tab") focus.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
}
