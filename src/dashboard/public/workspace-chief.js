import { renderCompound } from "./command-compound.js";
import { keepCommandContext, mountCommandScope } from "./command-scope.js";
import { isLocalChiefQuestion } from "./command-routing.js";
import { bindComparisonEditor, fundingQuestion } from "./command-comparison.js";
import { renderAllocation } from "./command-approval.js";
import { chiefPosition, revealChiefPosition } from "./command-continuity.js";
import { metricText } from "./workspace-dom.js";
import { chatMain, chiefElement as $, avatar, createChiefPanels, createChiefProfile, empty, error, focusKey, label, text, time, update } from "./workspace-chief-panels.js";
import { el, link, button, get, jobPath, proposalPath, fileWorkPath, ownerResolutionLabel, retainJobEvidence } from "./workspace-ui.js";
import { commandAnnouncement, renderCommandAnswer } from "./command-answer.js";
import { renderConversationAnswer } from "./job-export.js";
import { currentChiefOverview, observeChiefOverview, refreshChiefOverview, teamStatus } from "./workspace-activity.js";
import { createRunActivity, executionPresentation } from "./workspace-run-activity.js";
import { createChiefModelPicker } from "./workspace-chief-models.js";
import { mountComposer } from "./workspace-composer.js";
import { message as chatMessage } from "./workspace-library.js";
import { createChatPages } from "./workspace-chat-pages.js";
import { conversationSelection, conversationUrl, createConversation, createReplyHeader, fitConversationEditor, presentTurn, readingPosition } from "./workspace-conversation.js";
import { mountCommandInspector } from "./command-inspector.js";
import { chiefSelection, profileUrl, trackProfileReturn } from "./profile-navigation.js";

chatMain.addEventListener("command-review", event => {
  const { container, operationId, requestId, conversationId } = event.detail;
  const command = thread.conversation?.messages.find(message => message.id === requestId)?.command;
  if (pendingPosition || positionError || event.target !== container || !container.isConnected || conversationId !== thread.selection.id ||
      command?.kind !== "proposal" || command.operationType !== "wallet_allocation" ||
      command.operationId !== operationId || !command.allocation) return;
  renderAllocation(container, operationId);
});

const visibleChat = () => chatMain.getRootNode() === document;
const params = new URLSearchParams(visibleChat() ? location.search : "");
const position = chiefPosition(params);
let pendingPosition = position?.turn ? position : undefined;
let revealingPosition = false;
let positionError = position === null ? "This saved message is unavailable." : "";
const agentsWorkspace = document.body.classList.contains("ws-agents-workspace");
const launched = !agentsWorkspace && params.get("launch") === "1";
const controller = createConversation({ agentId: "chief-of-staff", base: "/api/chief/conversations",
  initialSelection: position === null ? { id: null, automatic: false } : agentsWorkspace ? conversationSelection(params) : chiefSelection(params),
  changed: conversationChanged,
  followingLatest: () => followsLatest && !pendingPosition && !positionError && !scroll.contains(document.activeElement)
    && !document.querySelector("dialog[open]") });
const thread = controller.state;
bindComparisonEditor(chatMain, controller, () => overview?.localComparisons && !overviewError && !commandScope?.selection && !commandScope?.blocked);
let overview = null;
let overviewError = "";
let historyRefresh;
let lastAnnouncement = "";
let lastResponseAnnouncement = "";
let editMode = "rename";
let showingArchived = false;
const panels = createChiefPanels({ openDialog, chatUrl });
const chatPages = createChatPages("/api/chief/conversations", () => renderChats());
let newChatId = null;
let creatingChat = false;
let profileRequested = params.get("profile") === "1";
const rendered = new WeakMap();
const turnNodes = new Map();
let stampDay = "";
let restoredAgentsScroll = false;
const scroll = $("scroll");
const restorePosition = trackProfileReturn("chief-of-staff", controller, scroll, turnNodes, syncScrollEdge);
const editor = $("message");
const fitEditor = fitConversationEditor(editor);
const updateComposer = mountComposer($("composer"), editor, $("composer").querySelector(".chief-composer-tools"));
const commandScope = agentsWorkspace ? null : mountCommandScope($("composer"), params, () => {
  syncProfileLinks();
  renderComposer();
}, announce, () => thread.selection.id);
const initialReviewPath = jobPath("chief-of-staff", "initial-review");
let initialReview, initialReviewRequest, initialReviewError;
const initialReviewView = launched ? createInitialReview() : null;
const relatedChat = link("Earlier related chat", "#", "ws-link");
relatedChat.hidden = true;
$("thread-heading").append(relatedChat);
const compactHeader = matchMedia("(width < 768px)");
const modelPicker = createChiefModelPicker({
  onChange: renderComposer, onRefresh: refresh,
  returnPath: () => {
    return conversationUrl(agentsWorkspace ? "/agents?bot=chief-of-staff" : "/chief", thread.selection);
  },
});

function syncConversationMenu() {
  $("conversation-menu").hidden = !thread.conversation && !compactHeader.matches;
}

function syncHeader() {
  const menu = $("conversation-menu");
  const controls = [$("previous"), $("next"), $("new-open"), $("activity-open")];
  const focused = controls.includes(document.activeElement) ? document.activeElement : null;
  if (compactHeader.matches) {
    menu.classList.add("chief-conversation-mobile");
    $("conversation-actions").prepend(...controls);
    menu.querySelector("summary").append($("activity-count"));
    chatMain.querySelector(".chief-page").prepend(chatMain.querySelector(".chief-mode"));
  } else {
    menu.classList.remove("chief-conversation-mobile");
    $("nav-actions").append(...controls.slice(0, 3));
    $("card-open").before(controls[3]);
    controls[3].append($("activity-count"));
    chatMain.querySelector(".chief-right-actions").before(chatMain.querySelector(".chief-mode"));
  }
  syncConversationMenu();
  if (focused) (compactHeader.matches && !menu.open ? menu.querySelector("summary") : focused).focus({ preventScroll: true });
}
for (const [id, title] of [["previous", "Previous conversation"], ["next", "Next conversation"], ["new-open", "New chat"], ["activity-open", "Team activity"]]) {
  $(id).append(el("span", "chief-menu-label", title));
}
compactHeader.addEventListener("change", syncHeader);
syncHeader();

let followsLatest = true;
let scrollAnchor;
let scrollSize = `${scroll.clientWidth}:${scroll.clientHeight}`;
function rememberScrollAnchor() {
  if (!followsLatest || thread.loadingEarlier) return readingPosition(scroll);
}
function restoreScrollAnchor(anchor, follow = followsLatest, revealAnswer = false) {
  if (follow && (turnNodes.size || initialReviewView)) {
    scroll.scrollTop = scroll.scrollHeight;
    // When a comparison is taller than the viewport, start with the recommendation.
    const latest = revealAnswer && $("history").lastElementChild?.querySelector(".command-answer");
    if (latest) {
      const offset = latest.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      if (offset < 0) scroll.scrollTop += offset - 12;
    }
  }
  else anchor?.();
  syncScrollEdge();
}
function syncScrollEdge() {
  scrollSize = `${scroll.clientWidth}:${scroll.clientHeight}`;
  let fade = scroll.scrollTop > 20;
  if (fade) {
    const top = scroll.getBoundingClientRect().top;
    fade = ![...scroll.querySelectorAll(".chief-approval, .chief-disclosure[open], .ws-run-disclosure[open]")].some(item => {
      const bounds = item.getBoundingClientRect();
      return bounds.top < top + 20 && bounds.bottom > top;
    });
  }
  scroll.classList.toggle("has-older-content", fade);
  followsLatest = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 80;
  scrollAnchor = rememberScrollAnchor();
  const hideJump = followsLatest || (!turnNodes.size && !initialReviewView);
  if (hideJump && document.activeElement === $("jump")) scroll.focus({ preventScroll: true });
  $("jump").hidden = hideJump;
}
scroll.addEventListener("scroll", () => {
  if (scrollSize !== `${scroll.clientWidth}:${scroll.clientHeight}`) return;
  syncScrollEdge();
}, { passive: true });
scroll.addEventListener("toggle", syncScrollEdge, true);
scroll.addEventListener("transitionend", event => {
  if (event.pseudoElement === "::details-content") syncScrollEdge();
});
// Showing the jump control can also change the transcript height. Restore the
// reading position on the next frame, outside the current resize delivery.
new ResizeObserver(() => requestAnimationFrame(() => restoreScrollAnchor(scrollAnchor))).observe(scroll);
$("jump").addEventListener("click", () => {
  scroll.focus({ preventScroll: true });
  scroll.scrollTo({ top: scroll.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
});

function restoreDraft() {
  if (editor.value !== thread.draft) {
    editor.value = thread.draft;
    resizeEditor();
  }
}

async function post(path, data) {
  return get(`/api/chief${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data), signal: AbortSignal.timeout(15000),
  });
}

function chatUrl(id, automatic = false, blank = false) {
  const base = agentsWorkspace ? new URL(location.href) : new URL("/chief", location.origin);
  if (agentsWorkspace) base.searchParams.set("bot", "chief-of-staff");
  if (agentsWorkspace) for (const key of ["turn", "operation", "source", "claim"]) base.searchParams.delete(key);
  return conversationUrl(base, { id, automatic: id ? automatic : !blank });
}

function announce(message) {
  if (message !== lastAnnouncement) {
    lastAnnouncement = message;
    text("announcement", message);
  }
}

function chiefChanged() {
  document.dispatchEvent(new CustomEvent("chief-changed"));
  void refreshChiefOverview({ afterCurrent: true });
}

function statusLine() {
  if (overviewError) return "Status unavailable";
  if (!overview) return "Checking status…";
  return teamStatus(overview).label;
}

function renderOverview() {
  const profile = overview?.profile;
  syncProfileLinks();
  const name = profile?.name || "Chief of Staff";
  text("name", name);
  $("name").title = name;
  const status = statusLine();
  text("status", status.startsWith("Idle · ") ? "Idle" : overviewError ? status : teamStatus(overview).shortLabel || status);
  $("status").title = status;
  avatar($("header-avatar"), name, profile?.avatar);
  avatar($("welcome-avatar"), name, profile?.avatar);
  avatar($("card-avatar"), name, profile?.avatar);
  text("card-name", name);
  $("profile-open").disabled = !profile;
  $("card-edit").disabled = !profile;
  $("card-open").disabled = !profile;
  const count = overview?.summary?.running;
  if (overviewError || overview?.partial || count == null) text("activity-count", "—");
  else metricText(count, $("activity-count"));
  $("activity-count").hidden = !overview?.profile || count === 0;
  $("activity-open").setAttribute("aria-label", `Team activity. ${statusLine()}`);
  $("new").disabled = !profile || creatingChat;
  $("new-open").disabled = $("new").disabled;
  $("previous").disabled = !thread.conversation?.olderConversationId;
  $("next").disabled = !thread.conversation?.newerConversationId;
  panels.render({ overview, overviewError, chatId: thread.selection.id, status });
  renderChats();
  syncCard();
  if (profileRequested && profile) {
    profileRequested = false;
    profileEditor.open();
  }
}

let chatSearch;
async function searchChats(earlier = false) {
  const query = $("chat-search").value.trim();
  const before = earlier ? chatSearch?.next : null;
  const result = { query, archived: showingArchived, loading: true, rows: earlier ? chatSearch.rows : [], next: before };
  chatSearch = query ? result : undefined;
  renderChats();
  if (!query) return;
  try {
    const page = await post("/conversations/search", { query, archived: showingArchived, before });
    if (chatSearch !== result) return;
    result.rows = [...new Map([...result.rows, ...page.rows].map(row => [row.id, row])).values()];
    result.next = page.next;
  } catch {
    result.error = "Couldn’t search your conversations. Try again.";
  } finally {
    result.loading = false;
    if (chatSearch === result) renderChats();
  }
}

function renderChats() {
  const chatId = thread.selection.id;
  const query = $("chat-search").value.trim().toLocaleLowerCase();
  if (!overviewError && !overview?.conversationsUnavailable) chatPages.update(overview);
  const page = chatSearch ?? chatPages.page(showingArchived);
  const list = page.rows;
  update($("conversations"), [list, query, chatId, Boolean(overview), overviewError, showingArchived, page.next, page.loading, page.error], () => {
    if (!overview) return [empty(overviewError || "Loading chats…")];
    if (query && !list.length && (page.loading || page.error)) return [empty(page.error || "Searching chats…")];
    const rows = list.length ? el("ul", "chief-chat-list", ...list.map(chat => {
      const item = focusKey(link("", chatUrl(chat.id), "chief-chat-link"), `chat-${chat.id}`);
      item.append(el("strong", "", chat.title), el("span", "chief-meta", time(chat.updatedAt)));
      if (chat.id === chatId) item.setAttribute("aria-current", "page");
      return el("li", "", item);
    })) : empty(query ? page.next ? "No matching loaded chats." : "No matching chats." : showingArchived ? "No archived conversations." : "No conversations yet.");
    const more = focusKey(button(page.loading ? "Loading older chats…" : "Load older chats", () => void (query ? searchChats(true) : chatPages.load(showingArchived)), "chief-control"), "older-chats");
    more.disabled = page.loading;
    return [rows, page.error ? empty(page.error) : null, page.next ? more : null].filter(Boolean);
  });
}

function createTurn(message) {
  const node = el("article", "chief-turn");
  node.setAttribute("aria-label", "Message and response");
  node.dataset.messageId = message.id;
  const stamp = el("time", "chief-date-stamp", dateStamp(message.createdAt));
  stamp.dateTime = new Date(message.createdAt).toISOString();
  stamp.title = time(message.createdAt);
  const owner = chatMessage(message.text, true);
  owner.dataset.cloud = "owner";
  owner.classList.add("chief-bubble");
  owner.title = time(message.createdAt);
  const authorAvatar = el("span", "chief-avatar");
  authorAvatar.setAttribute("aria-hidden", "true");
  const author = el("h2", "", "Chief of Staff");
  const activity = message.command ? null : createRunActivity(`chief-of-staff/${message.jobId || `chief-chat-${message.id}`}`, { conversation: true });
  const answer = el("div", "chief-answer");
  const qualifier = el("p", "chief-meta chief-provisional-label");
  qualifier.hidden = true;
  const received = el("div", "chief-received", qualifier, answer);
  received.hidden = true;
  const details = el("div", "chief-turn-details");
  const delegationLinks = el("div", "chief-turn-delegation-links");
  delegationLinks.hidden = true;
  const byline = link(authorAvatar, profileUrl("chief-of-staff", true), "chief-byline");
  byline.append(author);
  byline.dataset.profileKey = message.id;
  byline.title = "View profile";
  const header = createReplyHeader(byline, activity, received, answer);
  focusKey(header.copy, `copy-${message.id}`);
  node.append(stamp, el("div", "chief-owner", message.sender !== "You" ? el("p", "chief-meta", message.sender ?? "Sender unavailable") : null, owner),
    el("article", "chief-response",
      activity?.element, header.element, received, details, delegationLinks));
  return { node, owner, stamp, author, authorAvatar, activity, header, answer, qualifier, received, details, delegationLinks,
    delegationLinkNodes: new Map(), output: "" };
}

function createInitialReview() {
  const heading = el("h2", "", "Initial business review");
  heading.id = "chief-initial-review-title";
  const identity = el("span", "chief-avatar");
  identity.setAttribute("aria-hidden", "true");
  const activity = createRunActivity("chief-of-staff/initial-review", { defaultOpen: true });
  const announcement = el("p", "visually-hidden");
  announcement.setAttribute("role", "status");
  const notice = el("p", "chief-meta", "Checking the saved assignment…");
  const qualifier = el("p", "chief-meta chief-provisional-label");
  const answer = el("div", "chief-answer");
  const received = el("div", "chief-received", qualifier, answer);
  const details = el("div", "chief-turn-details");
  const record = link("View job record", initialReviewPath, "button button-quiet");
  const header = createReplyHeader(el("header", "chief-byline", identity, heading), activity, received, answer);
  const node = el("section", "chief-response chief-initial-review",
    header.element,
    el("p", "chief-meta", "First assignment from setup"),
    announcement, notice, activity.element, received, details, record);
  node.id = "chief-initial-review";
  node.setAttribute("aria-labelledby", heading.id);
  activity.element.hidden = received.hidden = record.hidden = true;
  $("history").before(node);
  $("welcome").hidden = true;
  return { node, identity, header, announcement, notice, activity, qualifier, answer, received, details, record, output: "" };
}

function renderInitialReview() {
  if (!initialReviewView) return;
  const view = initialReviewView;
  const anchor = rememberScrollAnchor();
  const job = initialReview;
  const profile = overview?.profile;
  avatar(view.identity, profile?.name || "Chief of Staff", profile?.avatar);
  const notice = initialReviewError === "missing" ? "No initial review was recorded."
    : initialReviewError ? job ? `Couldn’t refresh this review. Last confirmed ${time(job.checkedAt)}.` : "Couldn’t check the saved assignment."
    : job ? "" : "Checking the saved assignment…";
  view.notice.hidden = !notice;
  if (view.notice.textContent !== notice) view.notice.textContent = notice;
  view.activity.element.hidden = view.record.hidden = !job;
  if (!job) {
    view.received.hidden = true;
    view.details.hidden = true;
    view.activity.update({ state: "unconfirmed", label: notice });
    view.header.update({ state: "unconfirmed", result: { text: "" } });
    renderConversationAnswer(view, "", []);
    update(view.details, null, () => []);
    if (view.announcement.textContent !== notice) view.announcement.textContent = notice;
    return;
  }
  const stale = Boolean(initialReviewError);
  const presentation = executionPresentation(job, { stale, paused: !overviewError && overview?.paused });
  const { state, result } = presentation;
  const status = state === "queued" ? `Queued · ${presentation.label.replace(/^Queued · /, "")}`
    : ["running", "streaming"].includes(state) && presentation.label !== "Current activity unavailable"
      ? `Working · ${presentation.label}` : presentation.label;
  view.activity.update({ ...presentation, label: status, waiting: false, publicSummary: job.publicSummary });
  if (view.announcement.textContent !== status) view.announcement.textContent = status;
  view.received.hidden = !result.text;
  view.header.update(presentation);
  const qualifier = result.kind === "committed" ? "Committed result" : result.qualifier;
  view.qualifier.hidden = !qualifier;
  if (view.qualifier.textContent !== qualifier) view.qualifier.textContent = qualifier;
  renderConversationAnswer(view, result.text, job.sources);
  const providerReason = !stale && !overviewError && state === "queued" && !overview?.composerModels?.canAuthorizeWork
    ? overview?.composerModels?.options.find(option => option.provider === "openai")?.reason : undefined;
  const proposal = !stale && !overviewError && job.proposal && overview?.attention.some(item => item.href === proposalPath(job.id));
  const blocker = job.error || providerReason;
  const reviewAction = !stale && state === "needs_review";
  const heldFocus = view.details.contains(document.activeElement);
  update(view.details, [blocker, providerReason, reviewAction, proposal, presentation.notices], () => [
    blocker ? el("p", state === "queued" ? "chief-meta" : "chief-turn-error", blocker) : null,
    providerReason && !job.error ? focusKey(link("Connection settings", "/settings#connections", "ws-link"), "initial-review-connection") : null,
    ...presentation.notices.map(notice => el("p", "chief-meta", notice)),
    reviewAction ? focusKey(link("Review this job", "/agents/chief-of-staff?tab=jobs#reviews", "button button-quiet"), "initial-review-decision") : null,
    proposal ? focusKey(link("Review proposed agent", `${proposalPath(job.id)}?from=chief`, "button button-quiet"), "initial-review-proposal") : null,
  ].filter(Boolean));
  view.details.hidden = !view.details.children.length;
  if (heldFocus && !view.details.contains(document.activeElement)) view.record.focus({ preventScroll: true });
  restoreScrollAnchor(anchor, view.read && followsLatest);
  view.read = true;
}

function refreshInitialReview() {
  if (!initialReviewView || thread.suspended || initialReviewRequest) return initialReviewRequest;
  initialReviewRequest = get(`/api${initialReviewPath}`).then(job => {
    initialReview = retainJobEvidence(initialReview, job);
    initialReviewError = undefined;
  }).catch(error => {
    if ([401, 403, 404].includes(error.status)) initialReview = undefined;
    initialReviewError = error.status === 404 ? "missing" : "unavailable";
  }).finally(() => {
    initialReviewRequest = undefined;
    if (!thread.suspended) renderInitialReview();
  });
  return initialReviewRequest;
}

function renderReview(turn, message) {
  const { command } = message;
  const stale = Boolean(thread.historyError) && command.cancellable;
  const output = stale ? "Review status unconfirmed." : command.output;
  const name = overview?.profile?.name || "Chief of Staff";
  turn.author.textContent = name;
  avatar(turn.authorAvatar, name, overview?.profile?.avatar);
  turn.activity.element.hidden = true;
  turn.activity.element.dataset.state = stale || command.state === "unconfirmed" ? "unconfirmed" : message.state;
  turn.received.hidden = turn.details.hidden = false;
  turn.header.update({ state: message.state, finishedAt: message.finishedAt, result: { text: output } });
  if (!turn.review) {
    turn.received.prepend(el("p", "chief-meta chief-turn-scope",
      [command.scopeLabel, "Received " + time(command.createdAt)].filter(Boolean).join(" · ")));
    const record = link("View Job", jobPath("chief-of-staff", command.jobId), "button button-quiet");
    const notice = el("span", "chief-meta");
    notice.setAttribute("role", "status");
    const cancellationId = crypto.randomUUID();
    const stop = button("Stop review", async () => {
      if (stop.getAttribute("aria-disabled") === "true") return;
      stop.setAttribute("aria-disabled", "true");
      notice.textContent = "Requesting stop…";
      try {
        await post("/operations/" + encodeURIComponent(command.operationId) + "/stop", {
          conversationId: command.conversationId, cancellationId,
        });
        notice.textContent = "";
      } catch {
        notice.textContent = "Stop unconfirmed. Check the Job before trying again.";
        if (turn.review.cancellable) stop.setAttribute("aria-disabled", "false");
      }
      if (!thread.suspended && thread.selection.id === command.conversationId) await controller.refresh();
    });
    stop.addEventListener("blur", () => { if (!turn.review.cancellable) stop.hidden = true; });
    turn.details.append(record, stop, notice);
    turn.review = { stop, notice, record };
    turn.answer.setAttribute("role", "status");
  }
  const { stop, notice, record } = turn.review;
  record.hidden = !message.jobExists;
  turn.review.cancellable = command.cancellable;
  if (!command.cancellable) {
    notice.textContent = "";
    stop.setAttribute("aria-disabled", "true");
    stop.hidden = document.activeElement !== stop;
  }
  renderConversationAnswer(turn, output, []);
}

function currentCommandScope(command) {
  return !pendingPosition && !positionError && !thread.suspended && !thread.conversation?.archived && !thread.historyError && !commandScope?.blocked &&
    thread.selection.id === command.conversationId && JSON.stringify(command.scope) ===
      JSON.stringify(commandScope?.selection?.scope ?? { kind: "portfolio" });
}

async function respondToChoice(command, text) {
  if (!currentCommandScope(command)) return "Return to the original chat and scope to choose this action.";
  if (!navigator.onLine || !overview?.localCommands || thread.pending.length) return "Check the connection and pending message first.";
  const id = await controller.submit({ text, command: true, workMode: "text", referenceId: command.requestId,
    context: commandScope?.selection });
  if (!id || thread.composerError) return thread.composerError || "Check the conversation before trying again.";
}

function fundingDraft(command, text) {
  if (!currentCommandScope(command) || command.scope.kind !== "portfolio") return "Return to the original chat and scope.";
  if (editor.value || editor.readOnly || editor.disabled) return "Finish your current draft first.";
  editor.value = text;
  editor.dispatchEvent(new Event("input", { bubbles: true }));
  editor.focus({ preventScroll: true });
  return "Review the draft before sending. No funds have moved.";
}

function renderTurn(turn, message) {
  if (message.command?.operationType === "business_review") return renderReview(turn, message);
  if (message.command) {
    const name = overview?.profile?.name || "Chief of Staff";
    turn.author.textContent = name;
    avatar(turn.authorAvatar, name, overview?.profile?.avatar);
    turn.details.hidden = true;
    turn.received.hidden = false;
    turn.header.update({ state: message.command.state, finishedAt: message.finishedAt, result: { text: message.output } });
    if (!renderCompound(turn.answer, message.command, respondToChoice, fundingDraft, Boolean(pendingPosition || positionError))) {
      renderCommandAnswer(turn.answer, message.command);
    }
    return;
  }
  const presentation = executionPresentation(message, { stale: Boolean(thread.historyError) });
  const { result } = presentation;
  const final = result.kind === "committed";
  turn.activity.update({ ...presentation,
    outputLink: agentsWorkspace && message.jobExists ? { label: "View job record", href: jobPath("chief-of-staff", message.jobId) } : undefined,
  });
  const profile = overview?.profile;
  const name = profile?.name || "Chief of Staff";
  if (turn.author.textContent !== name) turn.author.textContent = name;
  avatar(turn.authorAvatar, name, profile?.avatar);
  const output = final ? (message.worker || message.proposal ? message.output.replace(/^```worker-proposal[ \t]*\r?\n[^\r\n]+\r?\n```[ \t]*$/gm, "").trim() : message.output)
    : result.text;
  turn.received.hidden = !output;
  turn.header.update(presentation);
  turn.qualifier.hidden = !result.qualifier;
  turn.qualifier.textContent = result.qualifier;
  renderConversationAnswer(turn, output, message.sources);
  const proposal = message.worker ? el("div", "chief-approval",
    el("div", "", el("strong", "", "Agent created"), el("p", "chief-meta", message.worker.name)),
    focusKey(link("View agent", `/agents/${encodeURIComponent(message.worker.id)}`, "button button-quiet"), `worker-${message.id}`))
    : message.proposal && message.jobId ? el("div", "chief-approval",
    el("div", "", el("strong", "", "Worker proposal"), el("p", "chief-meta", "Review the proposed role and spending limits.")),
    focusKey(link("Review proposal", `${proposalPath(message.jobId)}?chat=${encodeURIComponent(thread.selection.id)}`, "button button-quiet"), `proposal-${message.id}`)) : null;
  const focusedDecision = turn.details.contains(document.activeElement);
  const delegations = (message.delegations ?? []).map(row => {
    const labels = { pending: "Assignment pending confirmation", queued: "Assignment queued", running: "Worker is working", waiting: "Waiting · Needs attention", succeeded: "Worker completed", failed: "Worker failed", blocked: "Assignment blocked", unconfirmed: "Worker status unavailable" };
    const kind = row.requestedBy === "owner" ? "Owner instruction" : row.parentId ? "Revision" : null;
    const followupStates = { pending: "pending confirmation", queued: "queued", running: "running", waiting: "waiting · Needs attention", succeeded: "completed", failed: "failed", blocked: "blocked", unconfirmed: "status unavailable" };
    const status = row.ownerResolved ? `Resolved by owner · ${row.state === "succeeded" ? "Marked succeeded" : "Marked failed"}`
      : kind ? `${kind} ${followupStates[row.state] ?? "status unavailable"}` : labels[row.state] ?? "Status unavailable";
    const details = el("details", "", focusKey(el("summary", "chief-meta", kind ? `${kind} details` : "Assignment details"), `delegation-summary-${row.id}`),
      el("p", "chief-meta", row.task), row.output ? el("p", "chief-meta", row.output)
        : row.ownerResolved ? el("p", "chief-meta", "No committed Worker response.") : null);
    details.dataset.chiefDetail = `delegation-details-${row.id}`;
    const files = row.outputs?.files ?? [];
    return el("div", "chief-approval",
      el("div", "", el("strong", "", `${row.workerName} · ${status}`),
        row.error && !row.ownerResolved ? el("p", "chief-turn-error", row.error) : null, details,
        row.workerConversationId && row.state !== "blocked" ? focusKey(link("View Worker job", jobPath(row.workerId, row.workerJobId), "ws-link"), `worker-job-${row.id}`) : null,
        row.reviewJobId ? focusKey(link("View Chief review job", jobPath("chief-of-staff", row.reviewJobId), "ws-link"), `review-job-${row.id}`) : null,
        row.recovery ? focusKey(link(row.recovery.label, row.recovery.href, "ws-link"), `worker-recovery-${row.id}`) : null,
        files.length ? el("div", "chief-meta", row.outputs.status === "unavailable"
          ? "Last confirmed Worker file writes · Current references unavailable" : "Recorded Worker file writes · Contents verified when opened",
          ...files.map(file => el("div", "", focusKey(link(file.path, fileWorkPath(file)), `delegated-file-${row.id}-${file.path}`))))
          : row.outputs?.status === "unavailable" ? el("p", "chief-meta", "Worker output references unavailable.")
          : row.outputs?.status === "restricted" ? el("p", "chief-meta", "Worker output references are not authorized.") : null),
      null);
  });
  const linkedDelegations = new Set();
  for (const row of message.delegations ?? []) {
    if (!row.workerConversationId) continue;
    linkedDelegations.add(row.id);
    let anchor = turn.delegationLinkNodes.get(row.id);
    if (!anchor) {
      anchor = focusKey(link("", "#", "button button-quiet"), `delegation-${row.id}`);
      turn.delegationLinkNodes.set(row.id, anchor);
      turn.delegationLinks.append(anchor);
    }
    anchor.textContent = `View ${row.workerName} conversation`;
    anchor.href = `/agents?bot=${encodeURIComponent(row.workerId)}&chat=${encodeURIComponent(row.workerConversationId)}`;
    anchor.hidden = false;
  }
  for (const [id, anchor] of turn.delegationLinkNodes) anchor.hidden = !linkedDelegations.has(id);
  turn.delegationLinks.hidden = linkedDelegations.size === 0;
  const notices = presentation.notices;
  update(turn.details, [message.error, message.worker, message.proposal, message.delegations, notices], () => [
    message.error ? el("p", "chief-turn-error", message.error) : null,
    ...notices.map(notice => el("p", "chief-meta", notice)),
    proposal,
    ...delegations,
  ].filter(Boolean));
  turn.details.hidden = !message.error && !proposal && !delegations.length && !notices.length;
  if (focusedDecision && !turn.details.contains(document.activeElement)) {
    const target = turn.details.querySelector("a") || turn.author;
    if (target === turn.author) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
}

function dateStamp(value) {
  const date = new Date(value);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const day = date.toDateString() === now.toDateString() ? "Today" :
    date.toDateString() === yesterday.toDateString() ? "Yesterday" : date.toLocaleDateString(undefined, { dateStyle: "medium" });
  return `${day} ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

function renderConversation(arrivingId, appended = false) {
  const { conversation, historyError: conversationError } = thread;
  const chatId = thread.selection.id;
  const anchor = rememberScrollAnchor();
  const messages = conversation?.messages ?? [];
  const heading = $("thread-heading");
  heading.hidden = !conversation && !launched;
  const relatedId = conversation?.workSession?.relatedConversationId;
  relatedChat.hidden = !relatedId;
  if (relatedId) relatedChat.href = chatUrl(relatedId);
  text("conversation-title", conversation?.title || (launched ? "Chief of Staff" : "Conversation"));
  text("header-conversation", conversation?.title || "");
  $("header-conversation").hidden = !conversation;
  $("header-conversation").title = conversation?.title || "";
  $("rename-open").hidden = !conversation || conversation.archived;
  $("archive-open").hidden = !conversation || conversation.archived;
  $("unarchive").hidden = !conversation?.archived;
  syncConversationMenu();
  $("earlier").hidden = !thread.cursor;
  $("earlier").disabled = thread.loading;
  $("welcome").hidden = launched || Boolean(messages.length);
  const profile = overview?.profile;
  const disconnected = profile && !overviewError && overview?.canSend === false && !conversation?.archived && !overview.paused;
  let welcome = disconnected && overview.localCommands ? "What would you like to know?" : disconnected ? "Start a chat" : "What can I help with?";
  if (conversationError && !conversation) welcome = "Couldn’t load this conversation.";
  else if (chatId && !conversation) welcome = "Opening conversation…";
  else if (!overview) welcome = overviewError ? "Couldn’t load your workspace." : "Checking your workspace…";
  else if (!profile) welcome = overview.partial ? "Chief of Staff status unavailable." : "Set up your Chief of Staff.";
  else if (conversation?.archived) welcome = "This conversation is archived.";
  text("welcome-title", welcome);
  text("welcome-description", !profile && overview && !overview.partial ? "Start with a Chief of Staff to bring your team and business updates together." : disconnected && overview.localCommands ? "I can check your operating funds on this device." : profile?.description || "");
  $("setup").hidden = !overview || Boolean(profile) || overview.partial || Boolean(overviewError);
  $("connect").hidden = !disconnected || Boolean(conversationError);
  $("connect-footer").hidden = !disconnected || !$("welcome").hidden;
  text("connect-footer", overview?.localCommands ? "Connect AI for other questions" : "Connect AI to send messages");
  $("prompts").hidden = disconnected || !profile || Boolean(conversation?.archived || conversationError || (chatId && !conversation));
  const local = Boolean(overview?.localCommands && profile && !overviewError);
  $("layout").toggleAttribute("data-commands", local || messages.some(message => message.command));
  $("default-scope").hidden = !agentsWorkspace || !local;
  const suggest = local && !launched && !conversation?.archived && !conversationError && !(chatId && !conversation);
  $("command-prompts").hidden = !suggest;
  if (suggest) {
    $("prompts").hidden = true;
    text("welcome-title", "What would you like to know?");
    text("welcome-description", disconnected ? "I can check your records on this device." : "");
    $("connect-footer").hidden = true;
  }
  const inline = suggest && !messages.length;
  const footer = $("footer");
  if (inline !== $("welcome").contains(footer)) {
    const focused = footer.contains(document.activeElement) ? document.activeElement : null;
    if (inline) $("command-prompts").before(footer);
    else $("announcement").before(footer);
    focused?.focus({ preventScroll: true });
  }
  const history = $("history");
  const nearBottom = !thread.loadingEarlier && followsLatest;
  const first = !turnNodes.size;
  let changed = false;
  const today = new Date().toDateString();
  const refreshDates = today !== stampDay;
  stampDay = today;
  // Only a matched POST appends a single known turn. Every history page
  // still reconciles all visible data including withdrawals and corrections.
  if (!appended) {
    const ids = new Set(messages.map(message => message.id));
    for (const [id, turn] of turnNodes) {
      if (!ids.has(id)) {
        turn.node.remove();
        turnNodes.delete(id);
        changed = true;
      }
    }
  }
  for (let index = appended && !refreshDates ? messages.length - 1 : 0; index < messages.length; index++) {
    const message = messages[index];
    let turn = turnNodes.get(message.id);
    if (turn && Boolean(turn.activity) === Boolean(message.command)) {
      turn.node.remove();
      turn = null;
    }
    if (!turn) {
      turn = createTurn(message);
      turnNodes.set(message.id, turn);
    }
    const { node, stamp } = turn;
    const previous = messages[index - 1];
    if (refreshDates) {
      const displayDate = dateStamp(message.createdAt);
      if (stamp.textContent !== displayDate) stamp.textContent = displayDate;
    }
    const hideStamp = Boolean(previous && new Date(previous.createdAt).toDateString() === new Date(message.createdAt).toDateString()
      && message.createdAt - previous.createdAt < 30 * 60000);
    if (stamp.hidden !== hideStamp) stamp.hidden = hideStamp;
    if (history.children[index] !== node) {
      history.insertBefore(node, history.children[index] ?? null);
      changed = true;
    }
    const { checkedAt, ...visible } = message;
    const reviewBlocked = ["proposal", "compound", "clarification"].includes(message.command?.kind) && Boolean(pendingPosition || positionError);
    const content = message.command
      ? [message.command, message.funding, message.output, message.finishedAt]
      : [visible, Boolean(conversationError)];
    const signature = JSON.stringify([content, Boolean(conversationError), profile?.name, profile?.avatar, reviewBlocked]);
    if (rendered.get(node) !== signature) {
      renderTurn(turn, message);
      if (turn.funding || message.funding?.length) {
        turn.funding ??= el("div", "ws-actions");
        turn.funding.hidden = !message.funding?.length;
        turn.funding.replaceChildren(...(message.funding ?? []).map(item => focusKey(
          link(item.title + (item.state === "open" ? "" : " · " + item.state), item.reviewPath),
          "funding-" + item.id)));
        if (!turn.received.contains(turn.funding)) turn.received.append(turn.funding);
      }
      presentTurn(turn, message.id === arrivingId, nearBottom);
      rendered.set(node, signature);
      changed = true;
    }
  }
  if (changed) restoreScrollAnchor(anchor, nearBottom || first, first || Boolean(arrivingId));
  if (agentsWorkspace && !restoredAgentsScroll && chatId && messages.length) {
    restoredAgentsScroll = true;
    try {
      const saved = sessionStorage.getItem(`archipelago.agents.scroll:${chatId}`);
      if (saved !== null) { scroll.scrollTop = Number(saved); syncScrollEdge(); }
    } catch {}
  }
  if (!pendingPosition && !positionError) restoreEvidence();
  const last = messages.at(-1);
  if (last) {
    const state = last.command?.state ?? turnNodes.get(last.id).activity.element.dataset.state;
    const transition = `${last.id}:${state}`;
    if (lastResponseAnnouncement !== transition) {
      lastResponseAnnouncement = transition;
      announce(last.command ? commandAnnouncement(last.command) : ownerResolutionLabel(last) ?? (
        state === "unconfirmed" ? "Execution status unconfirmed. Showing the last recorded activity." :
        state === "streaming" ? "A provisional response is available." :
        state === "running" ? "Response started." :
        state === "succeeded" ? last.hasCommittedOutput === false ? "Completed. No committed response." : "Response completed." : label(state)));
    }
  }
  renderComposer();
}

function renderNotice() {
  const message = [overviewError, thread.historyError, positionError, overview?.partial ? "Some workspace records are unavailable." : ""].filter(Boolean).join(" ");
  text("notice-text", message);
  $("notice").hidden = !message;
}

function localQuestion() {
  const question = editor.value.trim().replace(/\s+/g, " ");
  return Boolean(commandScope?.selection) || isLocalChiefQuestion(question) || fundingQuestion(question, overview?.localComparisons ? thread.conversation : null);
}

function renderComposer() {
  const { conversation, pendingHere, pending } = thread;
  const { automatic } = thread.selection;
  const mode = $("work-mode");
  const models = overview?.composerModels;
  const subscriptionFirst = models?.defaultProvider === "chatgpt";
  const canAuthorize = models?.canAuthorizeWork && modelPicker.selection?.provider !== "chatgpt";
  const ready = Boolean(overview?.profile);
  const observed = !pendingPosition && !positionError && !overviewError && !overview?.conversationsUnavailable;
  const local = localQuestion();
  const eligibility = controller.composer({ ready, observed, local, paused: overview?.paused, allowPaused: false,
    canSend: overview?.canSend !== false, canRetry: ready && observed, canCheck: ready && !overviewError, canAuthorize, subscriptionFirst });
  const { recoveryNotice, blockedWork, active } = eligibility;
  $("pending").hidden = !pending.length;
  $("retry").hidden = !recoveryNotice.retryVisible;
  text("retry", recoveryNotice.checkOnly ? "Check submission" : "Retry same message");
  $("retry").disabled = !eligibility.retryAllowed;
  const target = recoveryNotice.linkSelection;
  $("recover-link").hidden = !target;
  if (target) $("recover-link").href = chatUrl(target.id, target.automatic, !target.automatic);
  if (pending.length) text("pending-text", recoveryNotice.message);
  editor.readOnly = eligibility.editorReadOnly;
  editor.disabled = eligibility.editorDisabled;
  mode.disabled = eligibility.modeLocked;
  mode.querySelector('option[value="files"]').disabled = !canAuthorize;
  mode.value = eligibility.workMode;
  const model = modelPicker.update(observed ? models : null, {
    locked: eligibility.modeLocked,
    pending: pendingHere, workMode: mode.value,
  });
  updateComposer(model, commandScope?.blocked || Boolean(commandScope?.selection && !overview?.localCommands) || !eligibility.sendAllowed || !local && !modelPicker.available);
  $("new").disabled = !overview?.profile || creatingChat;
  const hint = conversation?.archived ? "This chat is read-only." :
    local && !overview?.localCommands ? "Local answers are disabled. Your question stays on this device." :
    local && modelPicker.selection ? "Choose Auto to check local records." :
    local ? "Local records only. No AI request." : overview?.paused ? "Work is paused." :
    overview?.canSend === false ? "" :
    overview?.profile && !modelPicker.available ? "Choose an available model to send a message." :
    blockedWork ? "Authorized work needs an available bounded model. Choose another model or Text reply." :
    subscriptionFirst && !canAuthorize ? "ChatGPT plan · Text replies. Connect the OpenAI API for authorized work." :
    active ? automatic ? "Unrelated work can start a new chat. Related work waits for the current response." : "Draft a follow-up while the response finishes."
      : $("work-mode").value === "files" ? subscriptionFirst ? "OpenAI API · Approved limits apply." : "Authorized work, research, Gmail and Worker assignments · Approved limits apply."
      : automatic ? "Auto-select chat" : "";
  text("composer-hint", hint);
  $("composer-hint").hidden = !hint;
  $("new-open").disabled = $("new").disabled;
  $("previous").disabled = !conversation?.olderConversationId;
  $("next").disabled = !conversation?.newerConversationId;
  $("prompt-menu").hidden = editor.disabled || editor.readOnly;
  const suggestion = $("command-prompts").querySelector("[data-prompt]");
  const prompt = commandScope?.selection ? "What is the status?" : "What are my operating funds?";
  suggestion.hidden = Boolean(commandScope?.blocked);
  if (suggestion.dataset.prompt !== prompt) {
    suggestion.dataset.prompt = prompt;
    suggestion.firstChild.textContent = prompt + " ";
  }
}

async function refresh() {
  if (thread.suspended) return;
  await refreshChiefOverview();
  await Promise.all([historyRefresh, initialReviewRequest]);
}

function acceptOverview(data) {
  if (!visibleChat()) return;
  $("layout").removeAttribute("data-screen-starting");
  if (thread.suspended) return;
  overview = data;
  overviewError = !data || data.stale ? "Couldn’t refresh workspace status." : "";
  if (!overviewError && !data.conversationsUnavailable) controller.initialize(data.conversations[0]?.id, !profileRequested);
  renderOverview();
  renderNotice();
  renderComposer();
  renderInitialReview();
  void refreshInitialReview();
  historyRefresh = controller.refresh().then(async () => {
    if (thread.suspended) return;
    if (!thread.selection.id) renderConversation();
    renderNotice();
    if (pendingPosition && !revealingPosition && thread.conversation && !thread.historyError) {
      const target = pendingPosition;
      revealingPosition = true;
      const found = await revealChiefPosition(target, controller, turnNodes, scroll, syncScrollEdge);
      revealingPosition = false;
      if (pendingPosition !== target || found === undefined) return;
      pendingPosition = undefined;
      if (!found) positionError = "This saved message is unavailable.";
      renderConversation();
      renderNotice();
    }
    return restorePosition?.();
  });
}

function overviewInterval(data) {
  if (!visibleChat()) return 10000;
  const active = data?.active.some(job => job.state === "running" || job.state === "queued") ||
    launched && ["running", "queued"].includes(initialReview?.state) ||
    thread.conversation?.messages.some(message => message.state === "running" || message.state === "queued") ||
    data?.searchStatus?.state === "running" || data?.operation || thread.pending.length;
  if (overviewError || thread.historyError) return 5000;
  // A transcript read follows the overview request. Leave room for both reads
  // and rendering when a reply finishes just after the previous snapshot.
  if (thread.selection.id && data?.active.some(job =>
    job.state === "running" && job.conversationId === thread.selection.id)) return 500;
  return active ? 1000 : 10000;
}

function syncProfileLinks() {
  const href = profileUrl("chief-of-staff", true);
  for (const item of chatMain.querySelectorAll(".chief-identity, .chief-card-identity, #chief-welcome-avatar, a.chief-byline")) {
    if (overview?.profile) item.href = href;
    else item.removeAttribute("href");
  }
}

let lastControllerError = "";
function conversationChanged({ type: event, restoreDraft: draftChanged, historyChanged, arrivingId }) {
  if (event === "selection" && visibleChat()) {
    pendingPosition = undefined;
    positionError = "";
    const { id, automatic } = thread.selection;
    const url = new URL(chatUrl(id, automatic, !automatic), location.origin);
    if (launched) url.searchParams.set("launch", "1");
    if (commandScope) keepCommandContext(url);
    history.replaceState(history.state, "", url);
    syncProfileLinks();
    if (agentsWorkspace) document.dispatchEvent(new CustomEvent("chief-chat-selected"));
    scroll.scrollTop = 0;
  }
  if (event === "accepted") {
    announce("Message accepted.");
    chiefChanged();
  }
  if (draftChanged) restoreDraft();
  const message = thread.composerError;
  if (message || lastControllerError && $("send-error").textContent === lastControllerError) error("send-error", message);
  lastControllerError = message;
  if (event === "loading") $("earlier").disabled = thread.loading;
  if (historyChanged) {
    renderConversation(arrivingId, event === "accepted");
    renderNotice();
  } else renderComposer();
}

async function sendMessage() {
  if ($("send").disabled || commandScope?.blocked) return;
  const command = localQuestion(), context = commandScope?.selection;
  const text = editor.value, modelSelection = modelPicker.selection;
  if (context && !thread.selection.id && !await commandScope.confirmCurrent()) return;
  if (thread.suspended || $("send").disabled || editor.value !== text || modelPicker.selection !== modelSelection) return;
  const submitted = await controller.submit({ text, modelSelection, command, context,
    workMode: $("work-mode").value });
  if (thread.suspended) return;
  if (commandScope?.selection && thread.composerError) await commandScope.recheck();
  if (!thread.pendingHere && !editor.disabled && (document.activeElement === document.body ||
      $("composer").contains(document.activeElement))) editor.focus({ preventScroll: true });
  // Accepted messages already requested a fresh overview in chiefChanged.
  if (!submitted || thread.pending.length || thread.composerError || thread.historyError) await refresh();
}

function resizeEditor() {
  fitEditor();
  renderComposer();
}

const activityDialog = $("activity-dialog");
const cardDialog = $("card-dialog");
const card = $("card");
const layout = $("layout");
const profilePanelKey = "archipelago.chief.profile.expanded";
let cardWanted = false;
try { cardWanted = localStorage.getItem(profilePanelKey) === "true"; } catch {}
function setCardWanted(open) {
  cardWanted = open;
  try { localStorage.setItem(profilePanelKey, String(open)); } catch {}
}
let cardExplicit = false;
let activityOrigin;
let reopenCard = false;
const cardFits = () => !agentsWorkspace && matchMedia("(min-width: 1280px)").matches && layout.clientWidth >= 600 + 392;
let lastCardWide = cardFits();

function showPanel(dialog) {
  dialog.dataset.edge = "right";
  dialog.removeAttribute("data-swiped");
  dialog.showModal();
}

function syncCard() {
  const anchor = scrollAnchor;
  const follow = followsLatest;
  const wide = cardFits();
  const changedWidth = wide !== lastCardWide;
  lastCardWide = wide;
  const focused = card.contains(document.activeElement) ? document.activeElement : null;
  if (wide && cardDialog.open) {
    cardWanted = true;
    cardDialog.close();
  }
  if (!wide && changedWidth && !card.hidden && !cardDialog.open && !activityDialog.open && !$("profile-dialog").open && (cardExplicit || focused)) {
    $("card-slot").append(card);
    showPanel(cardDialog);
  }
  if (wide && card.parentElement !== layout) layout.insertBefore(card, activityDialog);
  const show = Boolean(overview?.profile) && (cardDialog.open || (wide && cardWanted && !activityDialog.open));
  card.hidden = !show && !cardDialog.contains(card);
  const docked = layout.classList.contains("has-profile");
  layout.classList.toggle("has-profile", wide && show && !cardDialog.open);
  $("card-open").setAttribute("aria-expanded", String(show));
  $("card-open").title = show ? "Hide profile" : "Show profile";
  if (changedWidth && focused) {
    if (show) requestAnimationFrame(() => focused.focus({ preventScroll: true }));
    else $("card-open").focus({ preventScroll: true });
  }
  if (docked !== layout.classList.contains("has-profile")) restoreScrollAnchor(anchor, follow);
}

function toggleCard() {
  if (cardFits()) {
    if (activityDialog.open) {
      setCardWanted(true);
      activityDialog.close();
    } else setCardWanted(!cardWanted);
    cardExplicit = cardWanted;
    syncCard();
  } else if (cardDialog.open) cardDialog.close();
  else if (overview?.profile) {
    cardExplicit = true;
    if (!cardDialog.contains(card)) $("card-slot").append(card);
    card.hidden = false;
    showPanel(cardDialog);
    syncCard();
  }
}

function openDialog(id, origin = document.activeElement) {
  const dialog = $(`${id}-dialog`);
  if (dialog.open) return;
  if (id === "activity") {
    activityOrigin = origin;
    reopenCard = cardDialog.open;
    if (cardDialog.open) cardDialog.close();
    if (cardFits() && !origin?.closest("dialog:modal")) {
      delete dialog.dataset.edge;
      dialog.show();
      const anchor = rememberScrollAnchor();
      const follow = followsLatest;
      layout.classList.add("has-inspector");
      restoreScrollAnchor(anchor, follow);
      dialog.querySelector("[data-chief-close]").focus({ preventScroll: true });
    } else showPanel(dialog);
    $("activity-open").setAttribute("aria-expanded", "true");
    syncCard();
  } else dialog.showModal();
}

function syncInspector() {
  if (activityDialog.open) {
    const inline = cardFits() && !activityOrigin?.closest("dialog:modal");
    if (inline !== layout.classList.contains("has-inspector")) {
      const focused = activityDialog.contains(document.activeElement) ? document.activeElement : null;
      activityDialog.close();
      layout.classList.toggle("has-inspector", inline);
      if (inline) {
        delete activityDialog.dataset.edge;
        activityDialog.show();
      } else showPanel(activityDialog);
      if (focused) focused.focus({ preventScroll: true });
    }
  }
  syncCard();
}
new ResizeObserver(syncInspector).observe(layout);
activityDialog.addEventListener("close", () => {
  if (activityDialog.open) return;
  const anchor = scrollAnchor;
  const follow = followsLatest;
  layout.classList.remove("has-inspector");
  $("activity-open").setAttribute("aria-expanded", "false");
  syncCard();
  restoreScrollAnchor(anchor, follow);
  if (reopenCard && !cardFits()) toggleCard();
  else if (activityOrigin?.getClientRects().length && !activityOrigin.closest("details:not([open])")) activityOrigin.focus({ preventScroll: true });
  else (compactHeader.matches ? $("conversation-menu").querySelector("summary") : $("activity-open")).focus({ preventScroll: true });
  reopenCard = false;
});
activityDialog.addEventListener("keydown", event => {
  if (event.key === "Escape" && $("layout").classList.contains("has-inspector")) {
    event.preventDefault();
    activityDialog.close();
  }
});
cardDialog.addEventListener("close", () => {
  if (cardDialog.open) return;
  syncCard();
  if (!activityDialog.open && !cardFits()) {
    cardExplicit = false;
    $("card-open").focus({ preventScroll: true });
  }
});

const restoreEvidence = mountCommandInspector({
  dialog: activityDialog, title: $("activity-title"), scroll, thread, syncScrollEdge, announce,
  open(origin) {
    activityOrigin = origin;
    openDialog("activity", origin);
    $("activity-open").setAttribute("aria-expanded", "false");
  },
  enabled: () => overview?.commandEvidence === true && !positionError && !thread.suspended,
  positionChanged: syncProfileLinks,
});

function openEdit(mode) {
  const { conversation } = thread;
  if (!conversation || conversation.archived) return;
  editMode = mode;
  const archive = mode === "archive";
  text("edit-title", archive ? "Archive chat" : "Rename chat");
  text("edit-save", archive ? "Archive chat" : "Save name");
  $("title-label").hidden = archive;
  $("title-input").disabled = archive;
  $("title-input").value = conversation.title;
  $("archive-description").hidden = !archive;
  error("edit-error");
  openDialog("edit");
}

for (const control of chatMain.querySelectorAll("[data-chief-close]")) {
  control.addEventListener("click", () => control.closest("dialog").close());
}
$("card-open").addEventListener("click", toggleCard);
$("card-close").addEventListener("click", () => {
  setCardWanted(false);
  cardExplicit = false;
  syncCard();
  $("card-open").focus({ preventScroll: true });
});
$("recent-open").addEventListener("click", event => openDialog("activity", event.currentTarget));
$("new-open").addEventListener("click", () => {
  if (compactHeader.matches) {
    $("conversation-menu").open = false;
    $("conversation-menu").querySelector("summary").focus({ preventScroll: true });
  }
  $("new").click();
});
for (const [id, targetId] of [["previous", "olderConversationId"], ["next", "newerConversationId"]]) {
  $(id).addEventListener("click", () => {
    const target = thread.conversation?.[targetId];
    if (target) location.assign(chatUrl(target));
  });
}
$("conversations-open").addEventListener("click", () => openDialog("conversations"));
$("activity-open").addEventListener("click", event => {
  if (compactHeader.matches) $("conversation-menu").open = false;
  if (activityDialog.open) activityDialog.close();
  else openDialog("activity", event.currentTarget);
});
$("chat-search").addEventListener("input", () => void searchChats());
$("archived-toggle").addEventListener("click", () => {
  showingArchived = !showingArchived;
  $("archived-toggle").setAttribute("aria-pressed", String(showingArchived));
  text("archived-toggle", showingArchived ? "Active chats" : "Archived");
  void searchChats();
});
$("unarchive").addEventListener("click", async () => {
  if (!thread.conversation?.archived || $("unarchive").disabled) return;
  $("unarchive").disabled = true;
  try {
    await post("/conversations", { id: thread.selection.id, archive: false });
    chiefChanged();
    await refresh();
  } catch {
    error("send-error", "Couldn’t restore the conversation. Try again.");
  } finally { $("unarchive").disabled = false; }
});
$("refresh").addEventListener("click", refresh);
$("earlier").addEventListener("click", () => void controller.loadEarlier());
$("retry").addEventListener("click", async () => {
  if (!thread.pendingHere || $("retry").disabled) return;
  await controller.recover(thread.pendingHere.id);
  if (thread.suspended) return;
  if (!thread.pendingHere && !editor.disabled) editor.focus({ preventScroll: true });
  await refresh();
});
$("work-mode").addEventListener("change", () => { controller.saveDraft(editor.value, $("work-mode").value); renderComposer(); });
$("rename-open").addEventListener("click", () => { $("conversation-menu").open = false; openEdit("rename"); });
$("archive-open").addEventListener("click", () => { $("conversation-menu").open = false; openEdit("archive"); });
$("composer").addEventListener("submit", event => { event.preventDefault(); void sendMessage(); });
editor.addEventListener("input", () => {
  controller.saveDraft(editor.value, $("work-mode").value);
  resizeEditor();
});
editor.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (!$("send").disabled) $("composer").requestSubmit();
  }
});
for (const prompt of chatMain.querySelectorAll("[data-prompt]")) {
  prompt.addEventListener("click", () => {
    if (editor.disabled || editor.readOnly) return;
    editor.value = prompt.dataset.prompt;
    controller.saveDraft(editor.value);
    $("prompt-menu").open = false;
    resizeEditor();
    editor.focus({ preventScroll: true });
  });
}

$("new").addEventListener("click", async () => {
  if ($("new").disabled) return;
  newChatId ??= crypto.randomUUID();
  creatingChat = true;
  $("new").disabled = true;
  $("new-open").disabled = true;
  error("chat-error");
  error("send-error");
  try {
    const result = await post("/conversations", { id: newChatId });
    location.assign(chatUrl(result.id));
  } catch (failure) {
    error($("conversations-dialog").open ? "chat-error" : "send-error", failure.message || "Couldn’t create a chat. Try again.");
    $("new").disabled = false;
  } finally {
    creatingChat = false;
    renderComposer();
  }
});
for (const id of ["conversation-menu", "prompt-menu"]) {
  const menu = $(id);
  menu.addEventListener("toggle", () => menu.querySelector("summary").setAttribute("aria-expanded", String(menu.open)));
}
document.addEventListener("click", event => {
  for (const menu of [$("conversation-menu"), $("prompt-menu")]) {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  }
});
document.addEventListener("keydown", event => {
  if (!visibleChat() || event.key !== "Escape") return;
  for (const menu of [$("conversation-menu"), $("prompt-menu")]) {
    if (!menu.open) continue;
    menu.open = false;
    menu.querySelector("summary").focus();
  }
});

const profileEditor = createChiefProfile({
  getProfile: () => overview?.profile,
  saveProfile: data => post("/profile", data),
  changed: () => { chiefChanged(); return refresh(); },
  closed: () => {
    if (agentsWorkspace && $("profile-open").getClientRects().length) $("profile-open").focus({ preventScroll: true });
    else if (card.hidden || card.closest("dialog:not([open])")) $("card-open").focus({ preventScroll: true });
    const url = new URL(location.href);
    if (url.searchParams.has("profile")) {
      url.searchParams.delete("profile");
      history.replaceState(history.state, "", url);
    }
  },
});
$("edit-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!thread.conversation || $("edit-save").disabled) return;
  const archive = editMode === "archive";
  const title = $("title-input").value.trim();
  if (!archive && !title) return;
  $("edit-save").disabled = true;
  error("edit-error");
  try {
    await post("/conversations", { id: thread.selection.id, ...(archive ? { archive: true } : { title }) });
    chiefChanged();
    $("edit-dialog").close();
    if (archive) location.assign(chatUrl(null));
    else await refresh();
  } catch (failure) {
    error("edit-error", failure.message || "Couldn’t update the chat.");
  } finally {
    $("edit-save").disabled = false;
  }
});
$("edit-dialog").addEventListener("close", () => {
  const summary = $("conversation-menu").querySelector("summary");
  if (summary.getClientRects().length) summary.focus({ preventScroll: true });
});

window.addEventListener("pagehide", () => {
  if (agentsWorkspace && thread.selection.id) try { sessionStorage.setItem(`archipelago.agents.scroll:${thread.selection.id}`, String(scroll.scrollTop)); } catch {}
});
window.addEventListener("pageshow", event => {
  if (event.persisted) {
    controller.restore();
    void refresh();
  }
});
if (window.visualViewport) {
  const fitViewport = () => {
    if (window.visualViewport.scale === 1) layout.style.setProperty("--chief-viewport", `${window.visualViewport.height}px`);
    else layout.style.removeProperty("--chief-viewport");
  };
  window.visualViewport.addEventListener("resize", fitViewport);
  fitViewport();
}

if (visibleChat() && location.hash === "#agents") location.replace("/agents");
if (visibleChat() && location.hash === "#revenue-goals") location.replace("/finance?tab=goals");
function startChat() {
  restoreDraft();
  void refreshInitialReview();
  observeChiefOverview(acceptOverview, overviewInterval);
}
let started = false;
// Prepare the header and empty state while parked. Admission recovery,
// draft restoration and transcript selection wait for the owner to enter.
if (!visibleChat()) {
  void currentChiefOverview().then(data => {
    if (visibleChat() || started || !data || data.stale) return;
    overview = data;
    renderOverview();
    if (!data.conversationsUnavailable && !data.conversations.length) renderConversation();
  });
}
function activateChat() {
  if (!visibleChat()) return;
  if (!started) {
    started = true;
    if (chatMain.hasAttribute("data-tab")) controller.restore();
    startChat();
  } else {
    syncHeader();
    void refresh();
  }
}
chatMain.addEventListener("workspace:activate", activateChat);
activateChat();
