import { el, link, button, get, jobPath, localTime, saveAgentJobDraft } from "./workspace-ui.js";
import { createRunActivity, providerLabel } from "./workspace-run-activity.js";
import { renderConversationAnswer } from "./job-export.js";

const pendingStates = ["queued", "running"];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const meta = value => el("p", "agents-meta", value);
const ph = name => { const icon = el("i", `ph ph-${name}`); icon.setAttribute("aria-hidden", "true"); return icon; };

export function mountWorkerChat(stage, agent, changed) {
  const base = `/api/agents/${encodeURIComponent(agent.id)}/conversations`;
  const storage = `archipelago.worker-chat:${agent.id}:`;
  const read = key => { try { return JSON.parse(sessionStorage.getItem(storage + key)); } catch { return null; } };
  const save = (key, value) => {
    try { if (value == null) sessionStorage.removeItem(storage + key); else sessionStorage.setItem(storage + key, JSON.stringify(value)); } catch {}
  };
  const params = new URLSearchParams(location.search);
  let chatId = params.get("chat");
  const intentionalBlank = params.get("new") === "1";
  const automatic = !intentionalBlank && (!chatId || params.get("auto") === "1");
  let initialized = false, sending = false, loading = false, stale = false, list, conversation;
  let cursor, pending, awaiting;
  const turns = new Map();
  const draftKey = () => `draft:${chatId || "new"}`;
  const pendingKey = () => automatic ? "pending:auto" : `pending:${chatId}`;
  const heading = el("h2", "", "Checking conversation…");
  const relatedChat = link("Earlier related chat", "#", "ws-link");
  relatedChat.hidden = true;
  const notice = meta(""); notice.setAttribute("role", "status");
  const history = el("div", "worker-chat-history");
  const scroll = el("div", "agents-run-scroll worker-chat-scroll", heading, relatedChat, notice);
  scroll.tabIndex = 0; scroll.setAttribute("aria-label", "Conversation");
  const loadEarlier = button("Load earlier messages", async () => {
    if (!cursor || loading) return;
    const requestedChat = chatId;
    loading = true; loadEarlier.disabled = true;
    try {
      const page = await get(`${base}/${requestedChat}?before=${encodeURIComponent(cursor)}`);
      if (requestedChat !== chatId) return;
      conversation = { ...conversation, messages: [...page.messages, ...conversation.messages] };
      cursor = page.next;
      renderHistory();
    } catch { notice.textContent = "Couldn’t load earlier messages. Try again."; }
    finally { loading = false; loadEarlier.disabled = false; }
  }, "ac-button");
  loadEarlier.hidden = true;
  scroll.append(loadEarlier, history);
  const editor = el("textarea");
  editor.rows = 2; editor.maxLength = 4000; editor.placeholder = `Message ${agent.name}…`;
  editor.setAttribute("aria-label", `Message ${agent.name}`);
  const send = el("button", "ac-send", ph("arrow-up")); send.type = "submit"; send.setAttribute("aria-label", "Send message");
  const model = el("span", "agents-next-provider agents-meta", providerLabel(agent.providerChain?.[0]));
  const mode = el("select", "agents-work-mode");
  mode.setAttribute("aria-label", "Conversation work mode");
  mode.append(new Option("Authorized work", "files"), new Option("Text reply", "text"));
  mode.title = "Use workspace files, enabled public research and shared Gmail within approved limits.";
  if (agent.providerChain?.[0] === "chatgpt") {
    mode.value = "text";
    mode.options[0].disabled = true;
    mode.title = "ChatGPT plan supports text replies. Authorized work requires a bounded paid model.";
  }
  const review = button("Review as job", () => {
    saveAgentJobDraft(agent.id, editor.value);
    location.assign(`/jobs/new?agent=${encodeURIComponent(agent.id)}&draft=1`);
  }, "ac-button");
  const form = el("form", "agents-job-action",
    editor, el("div", "agents-job-action-tools", review, mode, model, send));
  const feedback = meta(""); feedback.setAttribute("role", "status");
  const failure = el("p", "worker-chat-error"); failure.setAttribute("role", "alert"); failure.hidden = true;
  const retry = button("Retry same message", () => void submit(), "ac-button"); retry.hidden = true;
  const jump = button("Jump to latest", () => {
    scroll.focus({ preventScroll: true });
    scroll.scrollTop = scroll.scrollHeight;
    syncScrollEdge();
  }, "ac-button");
  jump.hidden = true;
  const footer = el("div", "agents-run-footer worker-chat-footer", el("div", "worker-chat-jump-row", jump), failure, retry, form, feedback);
  stage.append(scroll, footer);
  const nearEnd = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
  function syncScrollEdge() {
    const hide = !turns.size || nearEnd();
    if (hide && document.activeElement === jump) scroll.focus({ preventScroll: true });
    jump.hidden = hide;
  }
  scroll.addEventListener("scroll", syncScrollEdge, { passive: true });
  new ResizeObserver(syncScrollEdge).observe(scroll);

  function select(id) {
    if (id !== chatId) {
      conversation = null; cursor = undefined;
      turns.clear(); history.replaceChildren();
    }
    chatId = id;
    const url = new URL(location.href);
    url.searchParams.delete("auto");
    if (id) {
      url.searchParams.set("chat", id); url.searchParams.delete("new");
      if (automatic) url.searchParams.set("auto", "1");
    } else {
      url.searchParams.delete("chat");
      if (!automatic) url.searchParams.set("new", "1");
    }
    window.history.replaceState(null, "", url);
  }

  function restoreDraft() {
    const value = read(pendingKey());
    pending = value && uuid.test(value.id) && typeof value.text === "string" ? value : null;
    editor.value = pending?.text ?? read(draftKey()) ?? "";
  }

  function setError(text) { failure.textContent = text; failure.hidden = !text; }

  function syncComposer() {
    const active = conversation?.messages.some(message => pendingStates.includes(message.state));
    const available = list && !stale && (!chatId || conversation || pending?.create);
    editor.disabled = !initialized || Boolean(conversation?.archived);
    editor.readOnly = Boolean(pending || sending);
    mode.disabled = editor.disabled || editor.readOnly;
    if (pending) mode.value = pending.workMode ?? "text";
    send.disabled = !available || !list?.canSend || sending || Boolean(pending || awaiting || (!automatic && active) || conversation?.archived) || !editor.value.trim();
    review.disabled = sending || Boolean(pending);
    retry.hidden = !pending || sending;
    retry.disabled = !list?.canSend;
    feedback.textContent = sending ? "Saving message…" : pending ? "Message not yet confirmed. Retry uses the same request."
      : !list ? "Conversation status unavailable." : stale ? "Current conversation status unavailable."
      : !list.canSend ? "Connect an inference provider before sending." : conversation?.archived ? "This chat is archived."
      : list.paused ? "Agent paused or needs review. Messages will wait for dispatch."
      : awaiting ? "Checking the saved message…" : active ? automatic ? "Unrelated work can start a new chat. Related work waits for the current response." : "Wait for the current response."
       : mode.value === "files" ? "Workspace files, research and authorized Gmail · Approved limits apply."
      : automatic ? "Automatic chats · Select a chat to continue it directly." : "Selected chat · Messages stay here. Review as job for the manual launcher.";
  }

  function renderHistory() {
    const messages = conversation?.messages ?? [];
    const follow = nearEnd() && !loading;
    const top = scroll.getBoundingClientRect().top;
    const anchor = !follow && [...history.children].find(node => node.getBoundingClientRect().bottom > top);
    const offset = anchor ? anchor.getBoundingClientRect().top - top : 0;
    heading.textContent = conversation?.title || (chatId ? "Opening conversation…" : `Chat with ${agent.name}`);
    const relatedId = conversation?.workSession?.relatedConversationId;
    relatedChat.hidden = !relatedId;
    if (relatedId) relatedChat.href = `/agents?bot=${encodeURIComponent(agent.id)}&chat=${encodeURIComponent(relatedId)}`;
    notice.textContent = stale ? (conversation ? "Last confirmed messages. Refresh unavailable." : "Conversation unavailable. Retrying…")
      : !messages.length && !chatId ? `Send a message to ${agent.name}. ${automatic ? "Related work stays together." : "Replies stay in this conversation."}` : "";
    loadEarlier.hidden = !cursor;
    for (const message of messages) {
      let turn = turns.get(message.id);
      if (!turn) {
        const activity = createRunActivity(`${agent.id}/${message.jobId}`);
        const answer = el("div", "agents-job-answer ac-prose");
        const error = el("p", "worker-chat-error");
        const recovery = link("", "#", "ws-link"); recovery.hidden = true;
        const provisional = meta("");
        const sourceNotice = meta("");
        sourceNotice.hidden = true;
        const node = el("article", "worker-chat-turn",
          meta(`${message.sender || "You"} · ${localTime(message.createdAt)}`), el("div", "worker-chat-owner", message.text),
          message.delegation ? link("View originating Chief conversation", `/chief?chat=${encodeURIComponent(message.delegation.originConversationId)}`, "ws-link") : null,
          message.delegation?.originJobId ? link("View originating assignment job", jobPath("chief-of-staff", message.delegation.originJobId), "ws-link") : null,
          el("strong", "worker-chat-author", agent.name), activity.element, provisional, answer, sourceNotice, error, recovery);
        node.setAttribute("aria-label", "Message and response");
        history.append(node);
        turn = { node, activity, answer, error, recovery, provisional, sourceNotice, output: null };
        turns.set(message.id, turn);
      }
      const unconfirmed = message.state === "running" && (stale || !message.fresh);
      const state = unconfirmed ? "unconfirmed" : message.state;
      const label = message.ownerResolved ? `Marked ${message.state} by owner · No committed response`
        : unconfirmed ? "Execution unconfirmed" : {
        queued: list?.paused ? "Queued · Agent paused or needs review" : "Waiting to start",
        running: message.currentActivity || "Working", succeeded: "Response completed",
        failed: !message.jobExists && message.delegation ? "Assignment blocked" : "Couldn’t finish", needs_review: "Needs review",
      }[state];
      turn.activity.update({ ...message, state, label, events: message.activity, waiting: state === "running" && label === "Waiting for response",
        outputLink: message.jobExists ? { label: "View job record", href: jobPath(agent.id, message.jobId) } : undefined });
      const output = message.output ?? message.partialOutput ?? "";
      renderConversationAnswer(turn, output, message.sources);
      turn.sourceNotice.textContent = message.sourcesUnavailable ? "Source records unavailable." : "";
      turn.sourceNotice.hidden = !message.sourcesUnavailable;
      turn.provisional.textContent = !message.output && output ? "Provisional response · No committed result" : "";
      turn.error.textContent = message.error || "";
      turn.error.hidden = !message.error;
      turn.recovery.hidden = !message.recovery;
      if (message.recovery) {
        turn.recovery.textContent = message.recovery.label;
        turn.recovery.href = message.recovery.href;
      }
    }
    for (const [index, message] of messages.entries()) {
      const node = turns.get(message.id).node;
      if (history.children[index] !== node) history.insertBefore(node, history.children[index] ?? null);
    }
    if (follow) scroll.scrollTop = scroll.scrollHeight;
    else if (anchor) scroll.scrollTop += anchor.getBoundingClientRect().top - top - offset;
    syncScrollEdge();
  }

  function confirmPending() {
    if (!pending || !conversation?.messages.some(message => message.id === pending.id && message.text === pending.text)) return;
    clearPending();
  }

  function clearPending() {
    save(pendingKey(), null); save(`draft:${pending?.contextConversationId || chatId || "new"}`, null);
    pending = null; editor.value = ""; setError("");
  }

  async function refresh(nextList, unavailable = false) {
    list = nextList; stale = unavailable;
    if (!initialized && (list || chatId || intentionalBlank)) {
      if (!chatId && automatic) {
        const recovery = read(pendingKey());
        select(recovery ? recovery.contextConversationId : list?.conversations[0]?.id ?? null);
        changed();
      }
      initialized = true; restoreDraft();
    }
    if (chatId && !loading) {
      const requestedChat = chatId;
      loading = true;
      try {
        const page = await get(`${base}/${requestedChat}`);
        if (requestedChat !== chatId) return;
        const previous = conversation?.messages ?? [];
        if (previous.length) {
          const retained = new Map(previous.map(message => [message.id, message]));
          let incoming = page.messages;
          let before = page.next;
          while (before && !incoming.some(message => retained.has(message.id))) {
            const older = await get(`${base}/${requestedChat}?before=${encodeURIComponent(before)}`);
            if (requestedChat !== chatId) return;
            incoming = [...older.messages, ...incoming];
            before = older.next;
          }
          for (const message of incoming) retained.set(message.id, message);
          conversation = { ...page, messages: [...retained.values()] };
        } else {
          conversation = page;
          cursor = page.next;
        }
        confirmPending();
        if (awaiting && conversation.messages.some(message => message.id === awaiting)) awaiting = null;
      } catch { stale = true; }
      finally { loading = false; }
    }
    renderHistory(); syncComposer();
  }

  async function submit() {
    if (sending) return;
    if (!pending && send.disabled) return;
    if (!pending) {
      const create = !automatic && !chatId;
      if (create) {
        select(crypto.randomUUID());
        save("draft:new", null);
      }
      pending = { id: crypto.randomUUID(), text: editor.value, create, workMode: mode.value, ...(automatic ? { contextConversationId: chatId } : {}) };
      save(draftKey(), pending.text); save(pendingKey(), pending);
    }
    const submitted = pending;
    sending = true; setError(""); syncComposer(); changed();
    const post = (url, body) => get(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    try {
      if (submitted.create) await post(base, { id: chatId });
      const accepted = await post(automatic ? `${base}/messages` : `${base}/${chatId}/messages`,
        { id: submitted.id, text: submitted.text, workMode: submitted.workMode, ...(automatic ? { contextConversationId: submitted.contextConversationId } : {}) });
      if (accepted.id === submitted.id && pending?.id === submitted.id) {
        awaiting = submitted.id; clearPending();
      }
      if (accepted.conversationId !== chatId) select(accepted.conversationId);
      await refresh(list);
      if (pending) setError("Message saved response received, but history could not yet be confirmed.");
    } catch (error) {
      if (pending && ((error.status >= 400 && error.status < 500 && error.status !== 409 && !/could not confirm/i.test(error.message)) ||
          (error.status === 409 && /connect an inference provider/i.test(error.message)))) {
        save(pendingKey(), null);
        pending = null;
      }
      setError(error.message);
    }
    finally { sending = false; syncComposer(); changed(); }
  }
  editor.addEventListener("input", () => { save(draftKey(), editor.value); syncComposer(); });
  mode.addEventListener("change", syncComposer);
  form.addEventListener("submit", event => { event.preventDefault(); void submit(); });
  editor.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!send.disabled) form.requestSubmit();
    }
  });
  syncComposer();
  return { refresh, setModel: value => { model.textContent = value; } };
}
