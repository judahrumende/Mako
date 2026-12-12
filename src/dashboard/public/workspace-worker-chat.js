import { agentAvatar, el, link, button, jobPath, localTime, saveAgentJobDraft } from "./workspace-ui.js";
import { profileUrl, trackProfileReturn } from "./profile-navigation.js";
import { createRunActivity, executionPresentation, providerLabel } from "./workspace-run-activity.js";
import { renderConversationAnswer } from "./job-export.js";
import { conversationSelection, conversationUrl, createConversation } from "./workspace-conversation.js";

const meta = value => el("p", "agents-meta", value);
const ph = name => { const icon = el("i", `ph ph-${name}`); icon.setAttribute("aria-hidden", "true"); return icon; };

export function mountWorkerChat(stage, agent, changed) {
  const base = `/api/agents/${encodeURIComponent(agent.id)}/conversations`;
  const params = new URLSearchParams(location.search);
  const controller = createConversation({ agentId: agent.id, base, initialSelection: conversationSelection(params), changed: conversationChanged });
  const thread = controller.state;
  let initialized = false, listUnavailable = false, list;
  const turns = new Map();
  const heading = el("h2", "", "Checking conversation…");
  const relatedChat = link("Earlier related chat", "#", "ws-link");
  relatedChat.hidden = true;
  const notice = meta(""); notice.setAttribute("role", "status");
  const history = el("div", "worker-chat-history");
  const identity = link(agentAvatar(agent, agent.avatar), profileUrl(agent.id, true), "agents-profile-link");
  identity.append(el("strong", "agents-truncate", agent.name));
  identity.dataset.profileKey = "worker";
  identity.title = "View profile";
  const scroll = el("div", "agents-run-scroll worker-chat-scroll", identity, heading, relatedChat, notice);
  scroll.tabIndex = 0; scroll.setAttribute("aria-label", "Conversation");
  const loadEarlier = button("Load earlier messages", () => void controller.loadEarlier(), "ac-button");
  loadEarlier.hidden = true;
  scroll.append(loadEarlier, history);
  const editor = el("textarea");
  editor.rows = 2; editor.maxLength = 4000; editor.placeholder = `Message ${agent.name}…`;
  editor.setAttribute("aria-label", `Message ${agent.name}`);
  const send = el("button", "ac-send", ph("arrow-up")); send.type = "submit"; send.setAttribute("aria-label", "Send message");
  const model = el("span", "agents-next-provider agents-meta", providerLabel(agent.preferredProvider));
  const mode = el("select", "agents-work-mode");
  mode.setAttribute("aria-label", "Conversation work mode");
  mode.append(new Option("Authorized work", "files"), new Option("Text reply", "text"));
  mode.title = "Use workspace files, enabled public research and shared Gmail within approved limits.";
  const subscriptionFirst = agent.preferredProvider === "chatgpt";
  let canAuthorize = Boolean(agent.canAuthorizeWork);
  let textModel = "Text reply · Model unavailable", workModel = "Authorized work · Model unavailable";
  if (subscriptionFirst) {
    mode.value = "text";
    mode.title = "Authorized work requires the capped OpenAI API backup.";
  }
  const review = button("Review as job", () => {
    saveAgentJobDraft(agent.id, editor.value);
    location.assign(`/jobs/new?agent=${encodeURIComponent(agent.id)}&draft=1`);
  }, "ac-button");
  const form = el("form", "agents-job-action",
    editor, el("div", "agents-job-action-tools", review, mode, model, send));
  const feedback = meta(""); feedback.setAttribute("role", "status");
  const failure = el("p", "worker-chat-error"); failure.setAttribute("role", "alert"); failure.hidden = true;
  const retry = button("Retry same message", async () => {
    if (thread.pendingHere) await controller.recover(thread.pendingHere.id);
  }, "ac-button"); retry.hidden = true;
  const recoverLink = link("Open conversation awaiting confirmation", "#", "ws-link"); recoverLink.hidden = true;
  const jump = button("Jump to latest", () => {
    scroll.focus({ preventScroll: true });
    scroll.scrollTop = scroll.scrollHeight;
    syncScrollEdge();
  }, "ac-button");
  jump.hidden = true;
  const footer = el("div", "agents-run-footer worker-chat-footer", el("div", "worker-chat-jump-row", jump), failure, retry, recoverLink, form, feedback);
  stage.append(scroll, footer);
  const nearEnd = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
  function syncScrollEdge() {
    const hide = !turns.size || nearEnd();
    if (hide && document.activeElement === jump) scroll.focus({ preventScroll: true });
    jump.hidden = hide;
  }
  scroll.addEventListener("scroll", syncScrollEdge, { passive: true });
  new ResizeObserver(syncScrollEdge).observe(scroll);
  const restorePosition = trackProfileReturn(agent.id, controller, scroll, turns, syncScrollEdge);

  const selectionUrl = selection => conversationUrl(location.href, selection);

  function restoreDraft() {
    if (editor.value !== thread.draft) editor.value = thread.draft;
  }

  function syncComposer() {
    const { conversation, pendingHere, awaiting } = thread;
    const { automatic } = thread.selection;
    const stale = listUnavailable || Boolean(thread.historyError);
    const eligibility = controller.composer({ ready: initialized, observed: Boolean(list && !listUnavailable),
      paused: list?.paused, allowPaused: true, canSend: list?.canSend, canRetry: list?.canSend, canCheck: true, canAuthorize, subscriptionFirst });
    const { active, blockedWork, recoveryNotice } = eligibility;
    editor.disabled = eligibility.editorDisabled;
    editor.readOnly = eligibility.editorReadOnly;
    mode.disabled = eligibility.modeLocked;
    mode.options[0].disabled = !canAuthorize;
    mode.value = eligibility.workMode;
    model.textContent = mode.value === "files" ? workModel : textModel;
    model.title = model.textContent;
    send.disabled = !eligibility.sendAllowed;
    review.disabled = Boolean(pendingHere);
    retry.hidden = !recoveryNotice.retryVisible;
    retry.textContent = recoveryNotice.checkOnly ? "Check submission" : "Retry same message";
    retry.disabled = !eligibility.retryAllowed;
    recoverLink.hidden = !recoveryNotice.linkSelection;
    if (recoveryNotice.linkSelection) recoverLink.href = selectionUrl(recoveryNotice.linkSelection);
    feedback.textContent = recoveryNotice.message || (!list ? "Conversation status unavailable." : stale ? "Current conversation status unavailable."
      : !list.canSend ? "Connect an inference provider before sending." : conversation?.archived ? "This chat is archived."
      : list.paused ? "Agent paused or needs review. Messages will wait for dispatch."
      : awaiting ? "Checking the saved message…" : active ? automatic ? "Unrelated work can start a new chat. Related work waits for the current response." : "Wait for the current response."
      : blockedWork ? subscriptionFirst ? "Connect the capped OpenAI API backup in Settings or choose Text reply."
        : "Approve a request spending ceiling and connect the provider, or choose Text reply."
      : mode.value === "files" ? subscriptionFirst ? "Authorized work uses the capped OpenAI API backup · Approved limits apply." : "Workspace files, research and authorized Gmail · Approved limits apply."
      : subscriptionFirst && !canAuthorize ? "Text reply · Connect the capped API backup in Settings for authorized work."
      : automatic ? "Automatic chats · Select a chat to continue it directly." : "Selected chat · Messages stay here. Review as job for the manual launcher.");
    const message = thread.composerError;
    if (failure.textContent !== message) failure.textContent = message;
    failure.hidden = !message;
    loadEarlier.disabled = thread.loading;
  }

  function renderHistory() {
    const { conversation, cursor } = thread;
    const { id: chatId, automatic } = thread.selection;
    const stale = listUnavailable || Boolean(thread.historyError);
    const messages = conversation?.messages ?? [];
    const follow = nearEnd() && !thread.loadingEarlier;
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
        const sourceNotice = el("div", "agents-meta");
        sourceNotice.hidden = true;
        const author = link(agent.name, identity.href, "worker-chat-author");
        author.dataset.profileKey = message.id;
        author.title = "View profile";
        const node = el("article", "worker-chat-turn",
          meta(`${message.sender || "You"} · ${localTime(message.createdAt)}`), el("div", "worker-chat-owner", message.text),
          message.delegation ? link("View originating Chief conversation", `/chief?chat=${encodeURIComponent(message.delegation.originConversationId)}`, "ws-link") : null,
          message.delegation?.originJobId ? link("View originating assignment job", jobPath("chief-of-staff", message.delegation.originJobId), "ws-link") : null,
          author, activity.element, provisional, answer, sourceNotice, error, recovery);
        node.setAttribute("aria-label", "Message and response");
        history.append(node);
        turn = { node, activity, answer, error, recovery, provisional, sourceNotice, output: null };
        turns.set(message.id, turn);
      }
      const presentation = executionPresentation(message, { stale, paused: list?.paused });
      turn.activity.update({ ...presentation,
        outputLink: message.jobExists ? { label: "View job record", href: jobPath(agent.id, message.jobId) } : undefined });
      renderConversationAnswer(turn, presentation.result.text, message.sources);
      const notices = presentation.notices;
      const noticeSignature = JSON.stringify(notices);
      if (turn.sourceNotice.dataset.signature !== noticeSignature) {
        turn.sourceNotice.replaceChildren(...notices.map(text => meta(text)));
        turn.sourceNotice.dataset.signature = noticeSignature;
      }
      turn.sourceNotice.hidden = !notices.length;
      turn.provisional.textContent = presentation.result.qualifier;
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

  async function refresh(nextList, unavailable = false) {
    list = nextList; listUnavailable = unavailable;
    if (list) controller.initialize(list.conversations[0]?.id);
    initialized = Boolean(list || thread.selection.id || !thread.selection.automatic);
    syncComposer();
    await controller.refresh();
    renderHistory(); syncComposer();
    await restorePosition?.();
  }

  function conversationChanged({ type: event, restoreDraft: draftChanged, historyChanged }) {
    if (event === "selection") {
      turns.clear(); history.replaceChildren();
      window.history.replaceState(null, "", selectionUrl(thread.selection));
      identity.href = profileUrl(agent.id, true);
    }
    if (draftChanged) restoreDraft();
    if (historyChanged) renderHistory();
    syncComposer();
    if (["selection", "accepted", "settled"].includes(event)) changed();
  }
  editor.addEventListener("input", () => { controller.saveDraft(editor.value, mode.value); syncComposer(); });
  mode.addEventListener("change", () => { controller.saveDraft(editor.value, mode.value); syncComposer(); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!send.disabled) void controller.submit({ text: editor.value, workMode: mode.value });
  });
  editor.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!send.disabled) form.requestSubmit();
    }
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      controller.restore();
      void refresh(list, listUnavailable);
    }
  });
  restoreDraft();
  syncComposer();
  return { refresh, setModels: (text, work, authorized) => { textModel = text; workModel = work; canAuthorize = Boolean(authorized); syncComposer(); } };
}
