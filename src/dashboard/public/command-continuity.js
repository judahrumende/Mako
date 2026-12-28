// A link is a position in authorised history, never a request or a capability.
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const fields = ["chat", "turn", "operation", "source", "claim"];

export function chiefPosition(params) {
  const chat = params.get("chat"), turn = params.get("turn");
  const operation = params.get("operation"), source = params.get("source");
  const claim = params.get("claim");
  if (chat === null && turn === null && operation === null && claim === null) return;
  if (!uuid(chat) || fields.some(key => params.getAll(key).length > 1) || params.get("new") === "1" ||
      (turn !== null && !uuid(turn)) || (operation !== null && (!turn || !uuid(operation))) ||
      (claim !== null && (!source || !/^(?:0|[1-9]\d{0,5})$/.test(claim))) ||
      (source !== null && (!turn || !/^[a-z][a-z0-9_-]{0,63}$/i.test(source)))) return null;
  return { chat, turn, operation, source, claim };
}

export function withChiefPosition(path, position) {
  const url = new URL(path, "http://localhost");
  for (const field of fields) {
    if (position[field]) url.searchParams.set(field, position[field]);
    else url.searchParams.delete(field);
  }
  return url.pathname + url.search;
}

// Undefined means ordinary Studio navigation. Null is an invalid explicit handoff.
export function desktopChiefPath(hash) {
  if (!hash.startsWith("#/chief?")) return;
  const position = chiefPosition(new URLSearchParams(hash.slice("#/chief?".length)));
  return position && withChiefPosition("/chief", position);
}

export function selectedTurn(conversation, position) {
  if (conversation.id !== position.chat) return;
  const message = conversation.messages.find(message => message.id === position.turn);
  const answer = message?.command;
  if (answer && (answer.conversationId !== position.chat || answer.requestId !== position.turn)) return;
  if (position.operation && answer?.operationId !== position.operation &&
      !(answer?.kind === "compound" && answer.children?.some(child => child.operationId === position.operation))) return;
  if (position.source && !answer?.sources?.some(source => source.id === position.source)) return;
  if (position.claim != null && answer?.rows?.[position.claim]?.source !== position.source) return;
  return message;
}

// Reuse the controller's scoped history paging, cancellation and stale-response checks.
export async function revealChiefPosition(position, controller, turns, scroll, syncScrollEdge) {
  const thread = controller.state;
  const current = () => !thread.suspended && thread.selection.id === position.chat;
  const visited = new Set();
  while (current() && !turns.has(position.turn) && thread.cursor && !visited.has(thread.cursor)) {
    visited.add(thread.cursor);
    await controller.loadEarlier();
  }
  if (!current()) return;
  const node = turns.get(position.turn)?.node;
  if (!node || !selectedTurn(thread.conversation, position)) return false;
  scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  syncScrollEdge();
  return true;
}
