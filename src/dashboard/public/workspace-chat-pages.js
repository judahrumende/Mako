import { get } from "./workspace-ui.js";

function merge(rows, next) {
  return [...new Map([...rows, ...next].map(chat => [chat.id, chat])).values()]
    .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

export function createChatPages(base, changed) {
  const makePage = () => ({ rows: [], next: null, extended: false, loading: false, error: "" });
  const active = makePage(), archived = makePage();
  const page = isArchived => isArchived ? archived : active;

  function update(records) {
    if (!records) return;
    for (const [scope, rows, next, other] of [
      [active, records.conversations, records.conversationsNext, records.archivedConversations],
      [archived, records.archivedConversations, records.archivedConversationsNext, records.conversations],
    ]) {
      if (scope.extended) {
        const moved = new Set(other.map(chat => chat.id));
        scope.rows = merge(scope.rows.filter(chat => !moved.has(chat.id)), rows);
      } else {
        scope.rows = rows;
        scope.next = next;
      }
    }
  }

  async function load(isArchived) {
    const scope = page(isArchived);
    if (scope.loading || !scope.next) return;
    scope.extended = true;
    scope.loading = true;
    scope.error = "";
    changed();
    try {
      const records = await get(`${base}?${isArchived ? "archivedBefore" : "before"}=${encodeURIComponent(scope.next)}`);
      scope.rows = merge(isArchived ? records.archivedConversations : records.conversations, scope.rows);
      scope.next = isArchived ? records.archivedConversationsNext : records.conversationsNext;
    } catch {
      scope.error = "Couldn’t load older chats. Try again.";
    } finally {
      scope.loading = false;
      changed();
    }
  }

  return { update, page, load };
}
