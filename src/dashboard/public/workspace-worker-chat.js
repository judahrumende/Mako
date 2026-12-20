import { agentPath, agentAvatar, el, link, button, jobPath, localTime, saveAgentJobDraft } from "./workspace-ui.js";
import { profileUrl, trackProfileReturn } from "./profile-navigation.js";
import { createRunActivity, executionPresentation } from "./workspace-run-activity.js";
import { mountComposer } from "./workspace-composer.js";
import { message as chatMessage } from "./workspace-library.js";
import { renderConversationAnswer } from "./job-export.js";
import { conversationSelection, conversationUrl, createConversation, createReplyHeader, fitConversationEditor, presentTurn, readingPosition } from "./workspace-conversation.js";

const meta = value => el("p", "agents-meta", value);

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
  const fitEditor = fitConversationEditor(editor);
  editor.rows = 1; editor.maxLength = 4000; editor.placeholder = `Message ${agent.name}…`;
  editor.setAttribute("aria-label", `Message ${agent.name}`);
  const mode = el("select", "agents-work-mode");
  mode.setAttribute("aria-label", "Conversation work mode");
  mode.append(new Option("Authorized work", "files"), new Option("Text reply", "text"));
  mode.title = "Use workspace files, enabled public research and shared Gmail within approved limits.";
  const subscriptionFirst = agent.preferredProvider === "chatgpt";
  let canAuthorize = Boolean(agent.canAuthorizeWork);
  let textModel = "Text reply · Model unavailable", workModel = "Authorized work · Model unavailable";
  if (subscriptionFirst) {
    mode.value = "text";
    mode.title = "Authorized work requires the capped OpenAI API.";
  }
  const review = button("Review as job", () => {
    saveAgentJobDraft(agent.id, editor.value);
    location.assign(`/jobs/new?agent=${encodeURIComponent(agent.id)}&draft=1`);
  }, "ac-button");
  const form = el("form", "agents-job-action");
  const updateComposer = mountComposer(form, editor, el("div", "agents-job-action-tools", review, mode));
  let sendAllowed = false;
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
  const path = agentPath(agent.id);
  const connect = link("Connect AI to send messages", path + (path.includes("?") ? "&" : "?") + "tab=settings#providers", "ws-link chat-connect-link");
  connect.hidden = true;
  const footer = el("div", "agents-run-footer worker-chat-footer", el("div", "worker-chat-jump-row", jump), failure, retry, recoverLink, form, connect, feedback);
  stage.append(scroll, footer);
  const nearEnd = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
  let followsLatest = true;
  let height = scroll.clientHeight;
  function syncScrollEdge() {
    height = scroll.clientHeight;
    followsLatest = nearEnd();
    const hide = !turns.size || followsLatest;
    if (hide && document.activeElement === jump) scroll.focus({ preventScroll: true });
    jump.hidden = hide;
  }
  scroll.addEventListener("scroll", () => {
    if (height === scroll.clientHeight) syncScrollEdge();
  }, { passive: true });
  scroll.addEventListener("toggle", syncScrollEdge, true);
  scroll.addEventListener("transitionend", event => {
    if (event.pseudoElement === "::details-content") syncScrollEdge();
  });
  new ResizeObserver(() => {
    if (followsLatest && turns.size) scroll.scrollTop = scroll.scrollHeight;
    syncScrollEdge();
  }).observe(scroll);
  const restorePosition = trackProfileReturn(agent.id, controller, scroll, turns, syncScrollEdge);

  const selectionUrl = selection => conversationUrl(location.href, selection);

  function restoreDraft() {
    if (editor.value !== thread.draft) {
      editor.value = thread.draft;
      fitEditor();
    }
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
    sendAllowed = eligibility.sendAllowed;
    updateComposer({ kind: "worker", summary: mode.value === "files" ? workModel : textModel, locked: eligibility.modeLocked }, !sendAllowed);
    review.disabled = Boolean(pendingHere);
    retry.hidden = !recoveryNotice.retryVisible;
    retry.textContent = recoveryNotice.checkOnly ? "Check submission" : "Retry same message";
    retry.disabled = !eligibility.retryAllowed;
    recoverLink.hidden = !recoveryNotice.linkSelection;
    if (recoveryNotice.linkSelection) recoverLink.href = selectionUrl(recoveryNotice.linkSelection);
    connect.hidden = !list || stale || list.canSend !== false || Boolean(conversation?.archived || recoveryNotice.message);
    feedback.textContent = recoveryNotice.message || (!list ? "Conversation status unavailable." : stale ? "Current conversation status unavailable."
      : conversation?.archived ? "This chat is archived." : !list.canSend ? ""
      : list.paused ? "Agent paused or needs review. Messages will wait for dispatch."
      : awaiting ? "Checking the saved message…" : active ? automatic ? "Unrelated work can start a new chat. Related work waits for the current response." : "Wait for the current response."
      : blockedWork ? subscriptionFirst ? "Connect the capped OpenAI API in Settings or choose Text reply."
        : "Approve a request spending ceiling and connect the provider, or choose Text reply."
      : mode.value === "files" ? subscriptionFirst ? "Authorized work uses the capped OpenAI API · Approved limits apply." : "Workspace files, research and authorized Gmail · Approved limits apply."
      : subscriptionFirst && !canAuthorize ? "Text reply · Connect the OpenAI API in Settings for authorized work."
      : automatic ? "Auto-select chat" : "");
    const message = thread.composerError;
    if (failure.textContent !== message) failure.textContent = message;
    failure.hidden = !message;
    loadEarlier.disabled = thread.loading;
  }

  function renderHistory(arrivingId) {
    const { conversation, cursor } = thread;
    const { id: chatId, automatic } = thread.selection;
    const stale = listUnavailable || Boolean(thread.historyError);
    const messages = conversation?.messages ?? [];
    const follow = nearEnd() && !thread.loadingEarlier;
    const restore = follow ? null : readingPosition(scroll);
    heading.textContent = conversation?.title || (chatId ? "Opening conversation…" : `Chat with ${agent.name}`);
    heading.hidden = messages.length > 0 || (!conversation?.title && !chatId);
    identity.hidden = messages.length > 0;
    const relatedId = conversation?.workSession?.relatedConversationId;
    relatedChat.hidden = !relatedId;
    if (relatedId) relatedChat.href = `/agents?bot=${encodeURIComponent(agent.id)}&chat=${encodeURIComponent(relatedId)}`;
    notice.textContent = stale ? (conversation ? "Last confirmed messages. Refresh unavailable." : "Conversation unavailable. Retrying…")
      : "";
    loadEarlier.hidden = !cursor;
    for (const message of messages) {
      let turn = turns.get(message.id);
      if (!turn) {
        const activity = createRunActivity(`${agent.id}/${message.jobId}`, { conversation: true });
        const answer = el("div", "agents-job-answer ac-prose");
        const error = el("p", "worker-chat-error");
        const recovery = link("", "#", "ws-link"); recovery.hidden = true;
        const provisional = meta("");
        const sourceNotice = el("div", "agents-meta");
        sourceNotice.hidden = true;
        const author = link(agentAvatar(agent), identity.href, "worker-chat-author");
        author.append(el("span", "", agent.name));
        author.dataset.profileKey = message.id;
        author.title = "View profile";
        const owner = chatMessage(message.text, true);
        owner.dataset.cloud = "owner";
        owner.classList.add("worker-chat-owner");
        const received = el("div", "worker-chat-received", provisional, answer);
        const header = createReplyHeader(author, activity, received, answer);
        const node = el("article", "worker-chat-turn",
          meta(`${message.sender ?? "Sender unavailable"} · ${localTime(message.createdAt)}`), owner,
          message.delegation ? link("View originating Chief conversation", `/chief?chat=${encodeURIComponent(message.delegation.originConversationId)}`, "ws-link") : null,
          message.delegation?.originJobId ? link("View originating assignment job", jobPath("chief-of-staff", message.delegation.originJobId), "ws-link") : null,
          activity.element, header.element, received, sourceNotice, error, recovery);
        node.setAttribute("aria-label", "Message and response");
        history.append(node);
        turn = { node, owner, activity, header, received, answer, error, recovery, provisional, sourceNotice, output: null };
        turns.set(message.id, turn);
      }
      const presentation = executionPresentation(message, { stale, paused: list?.paused });
      turn.activity.update({ ...presentation,
        outputLink: message.jobExists ? { label: "View job record", href: jobPath(agent.id, message.jobId) } : undefined });
      turn.received.hidden = !presentation.result.text;
      turn.header.update(presentation);
      renderConversationAnswer(turn, presentation.result.text, message.sources);
      presentTurn(turn, message.id === arrivingId, follow);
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
    else restore?.();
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

  function conversationChanged({ type: event, restoreDraft: draftChanged, historyChanged, arrivingId }) {
    if (event === "selection") {
      turns.clear(); history.replaceChildren();
      window.history.replaceState(null, "", selectionUrl(thread.selection));
      identity.href = profileUrl(agent.id, true);
    }
    if (draftChanged) restoreDraft();
    if (historyChanged) renderHistory(arrivingId);
    syncComposer();
    if (["selection", "accepted", "settled"].includes(event)) changed();
  }
  editor.addEventListener("input", () => { fitEditor(); controller.saveDraft(editor.value, mode.value); syncComposer(); });
  mode.addEventListener("change", () => { controller.saveDraft(editor.value, mode.value); syncComposer(); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (sendAllowed) void controller.submit({ text: editor.value, workMode: mode.value });
  });
  editor.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (sendAllowed) form.requestSubmit();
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
