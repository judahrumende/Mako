import { el, link, button, get, jobPath, proposalPath, fileWorkPath, workspaceIcon as glyph } from "./workspace-ui.js";
import { renderJobDraft, copyJob } from "./job-export.js";
import { confirmedRunning, dispatchLabel, teamStatus } from "./workspace-activity.js";
import { createRunActivity } from "./workspace-run-activity.js";
import { createChiefModelPicker } from "./workspace-chief-models.js";
import { createChatPages } from "./workspace-chat-pages.js";

const $ = id => document.getElementById(`chief-${id}`);
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const pendingKey = "archipelago.chief.pending";
const draftKey = "archipelago.chief.drafts";
const presets = ["initials", "ink", "sage", "rose", "violet"];
const states = {
  queued: "Queued",
  running: "Running",
  succeeded: "Completed",
  failed: "Couldn’t finish",
  needs_review: "Needs your attention",
};
const params = new URLSearchParams(location.search);
const agentsWorkspace = document.body.classList.contains("ws-agents-workspace");
let chatId = params.get("chat");
const intentionalBlank = params.get("new") === "1";
const automatic = !intentionalBlank && (!chatId || params.get("auto") === "1");
let overview = null;
let conversation = null;
let earlierMessages = [];
let earlierCursor;
let loadingEarlier = false;
let overviewError = "";
let conversationError = "";
let pending = readPending();
let busy = false;
let pollTimer;
let currentRefresh;
let refreshAgain = false;
let lastAnnouncement = "";
let lastResponseAnnouncement = "";
let profileAvatar = "initials";
let avatarRead = 0;
let editMode = "rename";
let showingArchived = false;
const chatPages = createChatPages("/api/chief/conversations", () => renderChats());
let newChatId = null;
let creatingChat = false;
let profileRequested = params.get("profile") === "1";
const rendered = new WeakMap();
const turnNodes = new Map();
let stampDay = "";
let restoredAgentsScroll = false;
const scroll = $("scroll");
const editor = $("message");
const relatedChat = link("Earlier related chat", "#", "ws-link");
relatedChat.hidden = true;
$("thread-heading").append(relatedChat);
const compactHeader = matchMedia("(width < 768px)");
const modelPicker = createChiefModelPicker({
  trigger: $("model-trigger"), dialog: $("model-dialog"), onChange: renderComposer, onRefresh: refresh,
  returnPath: () => {
    const query = new URLSearchParams();
    if (agentsWorkspace) query.set("bot", "chief-of-staff");
    if (chatId) {
      query.set("chat", chatId);
      if (automatic) query.set("auto", "1");
    } else if (!automatic) query.set("new", "1");
    return `${agentsWorkspace ? "/agents" : "/chief"}${query.size ? `?${query}` : ""}`;
  },
});

function syncConversationMenu() {
  $("conversation-menu").hidden = !conversation && !compactHeader.matches;
}

function syncHeader() {
  const menu = $("conversation-menu");
  const controls = [$("previous"), $("next"), $("new-open"), $("activity-open")];
  const focused = controls.includes(document.activeElement) ? document.activeElement : null;
  if (compactHeader.matches) {
    menu.classList.add("chief-conversation-mobile");
    $("conversation-actions").prepend(...controls);
    menu.querySelector("summary").append($("activity-count"));
    document.querySelector(".chief-page").prepend(document.querySelector(".chief-mode"));
  } else {
    menu.classList.remove("chief-conversation-mobile");
    $("nav-actions").append(...controls.slice(0, 3));
    $("card-open").before(controls[3]);
    controls[3].append($("activity-count"));
    document.querySelector(".chief-right-actions").before(document.querySelector(".chief-mode"));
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
  if (followsLatest) return null;
  const top = scroll.getBoundingClientRect().top;
  const node = [...$("history").querySelectorAll(".chief-date-stamp, .chief-bubble, .chief-byline, .ws-run-activity, .chief-provisional-label, .chief-answer > *, .chief-turn-details")]
    .find(item => !item.hidden && item.getBoundingClientRect().bottom > top + 1);
  if (!node) return null;
  const parent = node.parentElement;
  return { node, offset: node.getBoundingClientRect().top - top,
    parent, index: [...parent.children].indexOf(node) };
}
function restoreScrollAnchor(anchor, follow = followsLatest) {
  if (follow) scroll.scrollTop = scroll.scrollHeight;
  else if (anchor) {
    const node = anchor.node.isConnected ? anchor.node : anchor.parent.children[anchor.index];
    if (node?.isConnected) scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - anchor.offset;
  }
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
  const hideJump = followsLatest || !turnNodes.size;
  if (hideJump && document.activeElement === $("jump")) scroll.focus({ preventScroll: true });
  $("jump").hidden = hideJump;
}
scroll.addEventListener("scroll", () => {
  if (scrollSize !== `${scroll.clientWidth}:${scroll.clientHeight}`) return;
  syncScrollEdge();
}, { passive: true });
scroll.addEventListener("toggle", syncScrollEdge, true);
new ResizeObserver(() => restoreScrollAnchor(scrollAnchor)).observe(scroll);
$("jump").addEventListener("click", () => {
  scroll.focus({ preventScroll: true });
  scroll.scrollTo({ top: scroll.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
});

function readPending() {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey) ?? "null");
    if ((uuidPattern.test(value?.chatId) || (value?.automatic === true && value.chatId === null)) &&
        uuidPattern.test(value?.id) && typeof value.text === "string" && value.text.trim()) return value;
  } catch {}
  return null;
}

function setPending(value) {
  pending = value;
  try {
    if (value) sessionStorage.setItem(pendingKey, JSON.stringify(value));
    else sessionStorage.removeItem(pendingKey);
  } catch {}
}

function readDrafts() {
  try {
    const records = JSON.parse(sessionStorage.getItem(draftKey) ?? "[]");
    return Array.isArray(records) ? records.filter(item => item && typeof item.id === "string" && typeof item.text === "string" && item.text.length <= 4000) : [];
  } catch { return []; }
}

function saveDraft(id, value) {
  try {
    const records = readDrafts().filter(item => item.id !== id);
    if (value) records.unshift({ id, text: value });
    sessionStorage.setItem(draftKey, JSON.stringify(records.slice(0, 12)));
  } catch {}
}

function restoreDraft() {
  if (pending || busy) return;
  editor.value = readDrafts().find(item => item.id === (chatId || "new"))?.text ?? "";
  resizeEditor();
}

async function post(path, data) {
  return get(`/api/chief${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data), signal: AbortSignal.timeout(15000),
  });
}

function chatUrl(id, auto = false) {
  if (agentsWorkspace) {
    const query = new URLSearchParams(location.search);
    query.set("bot", "chief-of-staff");
    query.delete("run");
    query.delete("new");
    query.delete("auto");
    if (id) query.set("chat", id);
    else query.delete("chat");
    if (id && auto) query.set("auto", "1");
    return `/agents?${query}`;
  }
  return id ? `/chief?chat=${encodeURIComponent(id)}${auto ? "&auto=1" : ""}` : "/chief";
}

function pendingHere() {
  return pending && (pending.automatic ? automatic : (!chatId && (!intentionalBlank || pending.create)) || pending.chatId === chatId);
}

function time(value) {
  const date = new Date(value);
  return value == null || Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function text(id, value) {
  const node = $(id);
  if (node.textContent !== value) node.textContent = value;
}

function error(id, message = "") {
  text(id, message);
  $(id).hidden = !message;
}

function announce(message) {
  if (message !== lastAnnouncement) {
    lastAnnouncement = message;
    text("announcement", message);
  }
}

function chiefChanged() {
  document.dispatchEvent(new CustomEvent("chief-changed"));
}

function localLink(href) {
  try {
    const url = new URL(href, location.origin);
    return url.origin === location.origin && /^https?:$/.test(url.protocol) ? url.pathname + url.search + url.hash : null;
  } catch { return null; }
}

function sourceUrl(href) {
  try {
    const url = new URL(href);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function avatar(node, name, selection) {
  const initials = name === "Chief of Staff" ? "CS" : String(name || "Chief of Staff").trim().split(/\s+/u).slice(0, 2)
    .map(word => Array.from(word)[0]).join("").toLocaleUpperCase() || "C";
  const image = typeof selection === "string" && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(selection) && selection.length <= 150000;
  const tone = presets.includes(selection) ? selection : "initials";
  if (rendered.get(node) === `${initials}:${selection}`) return;
  rendered.set(node, `${initials}:${selection}`);
  node.dataset.tone = tone;
  if (image) {
    const img = el("img", "");
    img.src = selection;
    img.alt = "";
    img.addEventListener("error", () => { node.textContent = initials; }, { once: true });
    node.replaceChildren(img);
  } else node.textContent = initials;
}

function update(node, value, build) {
  const signature = JSON.stringify(value);
  if (rendered.get(node) === signature) return false;
  const focus = node.contains(document.activeElement) ? document.activeElement.dataset.chiefFocus : null;
  const open = new Set([...node.querySelectorAll("details[open][data-chief-detail]")].map(item => item.dataset.chiefDetail));
  node.replaceChildren(...build());
  for (const item of node.querySelectorAll("details[data-chief-detail]")) item.open = open.has(item.dataset.chiefDetail);
  if (focus) [...node.querySelectorAll("[data-chief-focus]")].find(item => item.dataset.chiefFocus === focus)?.focus({ preventScroll: true });
  rendered.set(node, signature);
  return true;
}

function focusKey(node, key) {
  node.dataset.chiefFocus = key;
  return node;
}

function empty(message) {
  return el("p", "chief-meta chief-empty", message);
}

function label(state) {
  return states[state] ?? "Status unavailable";
}

function activeLabel(job) {
  if (job.state === "queued" && new Date(job.dueAt).getTime() > Date.now()) return "Scheduled";
  if (job.state === "running" && (overviewError || !confirmedRunning(job))) return "Execution unconfirmed";
  return label(job.state);
}

function statusLine() {
  if (overviewError) return "Status unavailable";
  if (!overview) return "Checking status…";
  return teamStatus(overview).label;
}

function renderOverview() {
  const profile = overview?.profile;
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
  text("activity-count", overviewError || overview?.partial || count == null ? "—" : String(count));
  $("activity-count").hidden = !overview?.profile || count === 0;
  $("activity-open").setAttribute("aria-label", `Team activity. ${statusLine()}`);
  $("new").disabled = !profile || Boolean(pending) || busy || creatingChat;
  $("new-open").disabled = $("new").disabled;
  $("previous").disabled = !conversation?.olderConversationId || Boolean(pending) || busy;
  $("next").disabled = !conversation?.newerConversationId || Boolean(pending) || busy;
  const sources = uniqueSources(overview?.sources ?? []);
  const attention = overview?.attention ?? [];
  update($("attention"), [attention, overview?.summary?.review, overviewError, overview?.partial], () => attention.length ? [
    focusKey(button(overviewError || overview?.partial ? "Review last recorded decisions ›" : `${overview?.summary?.review || attention.length} to review ›`, event => openDialog("activity", event.currentTarget), "chief-control chief-card-review"), "review-decisions"),
  ] : []);
  update($("sources"), [sources, overview?.searchStatus, overviewError, overview?.searchUnavailable, Boolean(profile)], () => sourceDisclosure(sources, overview?.searchStatus));
  renderTeamUpdate();
  renderPresence();
  renderOutputs();
  renderChats();
  renderActivity();
  renderSources(sources);
  syncCard();
  if (profileRequested && profile) {
    profileRequested = false;
    openProfile();
  }
}

function attentionRow(item, index) {
  let href = localLink(item.href);
  if (href?.startsWith("/inbox/worker-proposals/")) href += chatId ? `?chat=${encodeURIComponent(chatId)}` : "?from=chief";
  return el("div", "chief-approval",
    el("div", "", el("strong", "", item.title), el("p", "chief-meta", "Awaiting your review")),
    href ? focusKey(link(item.action || "Review", href, "button button-quiet"), `approval-${index}`) : null);
}

function uniqueSources(records) {
  const urls = new Map();
  for (const source of records) {
    const url = sourceUrl(source.url);
    if (url && !urls.has(url.href)) urls.set(url.href, { ...source, url: url.href, domain: url.hostname });
  }
  return [...urls.values()];
}

function sourceIcon() {
  const icon = el("span", "chief-source-icon");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  const circle = document.createElementNS(svg.namespaceURI, "circle");
  circle.setAttribute("cx", "12");
  circle.setAttribute("cy", "12");
  circle.setAttribute("r", "9");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", "M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z");
  svg.append(circle, path);
  icon.append(svg);
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

function sourceRow(source, full = false) {
  const title = source.title || "Untitled search result";
  const external = focusKey(link(el("strong", "", title), source.url, "chief-source-link"), `source-${source.url}`);
  external.append(el("span", "chief-source-arrow", "↗"));
  external.target = "_blank";
  external.rel = "noopener noreferrer";
  external.referrerPolicy = "no-referrer";
  external.setAttribute("aria-label", `Open source: ${title} (${source.domain}) in a new tab`);
  return el("article", "chief-source-row", sourceIcon(),
    el("div", "", external, el("p", "chief-meta", source.domain),
      source.snippet ? el("p", full ? "chief-source-snippet is-full" : "chief-source-snippet", source.snippet) : el("p", "chief-meta", "No excerpt provided.")));
}

function disclosure(title, children, key, active = false) {
  const summary = focusKey(el("summary", "chief-disclosure-summary",
    active ? el("span", "chief-live-dot") : null, title, el("span", "chief-chevron")), `${key}-summary`);
  const details = el("details", "chief-disclosure", summary, el("div", "chief-disclosure-body", ...children));
  details.dataset.chiefDetail = key;
  details.dataset.active = String(active);
  return details;
}

function sourceDisclosure(sources, searchStatus) {
  const unavailable = overviewError || overview?.searchUnavailable;
  const status = searchStatus?.message ? el("p", "chief-meta", unavailable ? "Previous discovery record" : searchStatus.message, searchStatus.day ? ` · ${searchStatus.day}` : "") : null;
  const active = !unavailable && searchStatus?.state === "running";
  if (!sources.length && !overview?.profile && !status && !unavailable) return [];
  const title = el("span", "chief-source-label", sourceIcon(),
    el("strong", "", "Business discovery"), el("span", "chief-meta", unavailable
      ? (sources.length ? `${sources.length} saved` : "Unavailable")
      : `${sources.length} ${sources.length === 1 ? "result" : "results"}`));
  const details = disclosure(title, [
    el("p", "chief-meta", unavailable ? "Last confirmed results · Current search status unavailable." : "Search results · Websites not verified as read."),
    status,
    sources.length ? el("div", "chief-source-list", ...sources.slice(0, 3).map(source => sourceRow(source))) : empty(unavailable ? "Search status unavailable." : "No results recorded."),
    sources.length ? focusKey(button(sources.length > 3 ? `View all ${sources.length} results` : "Full source details", () => openDialog("sources"), "chief-control chief-source-more"), "all-sources") : link("Open Sales", "/work?view=sales", "chief-output-more"),
  ], "discovery", active);
  details.classList.add("chief-evidence");
  return [details];
}

function renderSources(sources) {
  update($("sources-body"), [sources, overview?.searchStatus, overviewError, overview?.searchUnavailable], () => [
    el("p", "chief-meta", "Business discovery results. Websites not verified as read.", overview?.searchStatus?.day ? ` · ${overview.searchStatus.day}` : ""),
    overviewError || overview?.searchUnavailable ? empty("Last confirmed results. Current status unavailable.") : null,
    ...(sources.length ? [el("div", "chief-source-list", ...sources.map(source => sourceRow(source, true)))] : [empty("No search results recorded.")]),
  ].filter(Boolean));
}

function activityRow(job) {
  const finished = job.state === "succeeded" || job.state === "failed";
  const timestamp = finished ? (job.finishedAt ? `Finished ${time(job.finishedAt)}` : "Completion time unavailable")
    : job.state === "queued" && job.dueAt != null ? `Due ${time(job.dueAt)}`
      : job.lastEventAt ? `Last event ${time(job.lastEventAt)}` : job.startedAt ? `Started ${time(job.startedAt)}`
      : job.dueAt != null ? `Due ${time(job.dueAt)}` : "";
  const live = !overviewError && confirmedRunning(job);
  const icon = el("span", `chief-job-mark ${finished ? job.state : live ? "is-live" : ""}`, job.state === "succeeded" ? "✓" : job.state === "failed" ? "!" : "·");
  icon.setAttribute("aria-hidden", "true");
  const target = job.conversationId ? job.agentId === "chief-of-staff" ? chatUrl(job.conversationId)
    : `/agents?bot=${encodeURIComponent(job.agentId)}&chat=${encodeURIComponent(job.conversationId)}` : jobPath(job.agentId, job.id);
  const row = focusKey(link("", target, "chief-activity-job"), `job-${job.agentId}-${job.id}`);
  const next = overview?.next;
  const nextStatus = job.state === "queued" && next?.id === job.id && next.agentId === job.agentId ? nextAvailability(next) : null;
  row.append(icon, el("div", "chief-job-copy",
    el("p", "chief-meta", `${job.agentName || job.agentId} · ${activeLabel(job)}`),
    el("strong", "", job.title),
    !overviewError && confirmedRunning(job) && job.activity ? el("p", "chief-job-step", job.activity) : null,
    nextStatus && !overviewError ? el("p", "chief-meta", nextStatus) : null,
    timestamp ? el("p", "chief-meta", timestamp) : null),
    el("span", "chief-job-arrow", "›"));
  return row;
}

function visibleJob(job) {
  const { lastObservedAt: _, ...visible } = job;
  return visible;
}

function nextAvailability(next) {
  const due = next.dueAt <= (overview?.checkedAt ?? Date.now());
  return next.dispatcherState === "manual" ? "Manual launch required"
    : next.dispatcherState === "paused" ? "Paused"
      : next.dispatcherState === "unknown" ? "Dispatcher status unknown" : due ? "Waiting for dispatch" : "Scheduled";
}

function nextWork(next) {
  return el("div", "chief-next-work", el("strong", "", next.title || "Scheduled work"),
    el("p", "chief-meta", `${next.agentName || "Agent"} · ${nextAvailability(next)}`),
    el("p", "chief-meta", `Due ${time(next.dueAt)}`));
}

function completedChart(summary) {
  const days = summary?.daily;
  if (!summary?.historyComplete || !Array.isArray(days) || !days.some(day => day.completed || day.failed)) return null;
  const maximum = Math.max(1, ...days.map(day => day.completed + day.failed));
  const figure = el("figure", "chief-week-chart", el("figcaption", "", "Job outcomes · Last 7 UTC days"));
  const bars = el("div", "chief-week-bars");
  for (const day of days) {
    const date = new Date(`${day.day}T00:00:00Z`).toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" });
    const successful = el("span", "chief-week-success");
    const failed = el("span", "chief-week-failed");
    successful.style.setProperty("--bar-height", `${100 * day.completed / maximum}%`);
    failed.style.setProperty("--bar-height", `${100 * day.failed / maximum}%`);
    const bar = el("div", "chief-week-day", el("span", "chief-week-value", String(day.completed + day.failed)),
      el("div", "chief-week-track", failed, successful), el("span", "", date));
    bar.setAttribute("aria-label", `${day.day}: ${day.completed} completed, ${day.failed} failed`);
    bar.setAttribute("role", "img");
    bar.title = `${day.day}: ${day.completed} completed, ${day.failed} failed`;
    bars.append(bar);
  }
  figure.append(bars, el("p", "chief-meta", `${summary.completed} completed · ${summary.failed} failed`));
  return figure;
}

function renderTeamUpdate() {
  const status = statusLine();
  const show = overview?.profile && (overviewError || overview.partial || overview.active.length || overview.summary?.scheduled || overview.dispatcher?.fleetPaused);
  update($("team-update"), [status, Boolean(show)], () => show ? [
    focusKey(button(status, event => openDialog("activity", event.currentTarget), "chief-control chief-team-line"), "team-activity"),
  ] : []);
}

function renderPresence() {
  const presence = overview?.chiefPresence;
  const state = overviewError || !presence ? "unavailable" : presence.state;
  const labels = { running: presence?.activity || "Working", queued: "Queued", idle: "Idle", paused: "Chief paused",
    unconfirmed: "Activity unconfirmed", unavailable: "Status unavailable" };
  const at = presence?.lastActivityAt ?? presence?.lastCompletedAt;
  const partial = presence?.partial || overviewError || state === "unconfirmed";
  const activeAt = at != null ? `${partial ? "Last known activity" : "Last activity"} ${relativeTime(at)}` : "";
  text("presence", state === "idle" ? (at != null
    ? `${partial ? "Last known activity" : "Active"} ${relativeTime(at)}`
    : partial ? "Activity history incomplete" : "Idle") : labels[state] || "Status unavailable");
  $("presence").dataset.live = String(state === "running");
  $("presence").title = state === "idle" ? time(at) : "";
  $("last-active").hidden = state === "idle" || !activeAt;
  text("last-active", activeAt);
  $("last-active").title = time(at);
}

function relativeTime(value) {
  const elapsed = Math.max(0, Date.now() - value);
  const units = [[86400000, "day"], [3600000, "hour"], [60000, "minute"]];
  for (const [duration, unit] of units) {
    if (elapsed >= duration) return new Intl.RelativeTimeFormat(undefined, { numeric: "always" }).format(-Math.floor(elapsed / duration), unit);
  }
  return "just now";
}

function renderOutputs() {
  const results = overview?.chiefOutputs ?? [];
  const unavailable = overviewError || overview?.chiefOutputsPartial || !overview?.chiefOutputs;
  update($("outputs"), [results, Boolean(unavailable)], () => [
    el("div", "chief-outputs-heading", el("h2", "", "Outputs"),
      results.length ? focusKey(link("View all results", "/jobs?group=finished&agent=chief-of-staff", "chief-output-more"), "all-outputs") : null),
    ...(results.length ? results.map(job => {
      const item = focusKey(link("", jobPath(job.agentId, job.id), "chief-output-row"), `output-${job.id}`);
      const title = job.title || "Job result";
      item.append(el("span", "chief-output-icon", glyph("document")), el("span", "chief-output-title", title));
      item.title = `${title} · ${job.finishedAt ? `Completed ${time(job.finishedAt)}` : "Completion time unavailable"}`;
      return item;
    }) : [empty(unavailable ? "Results unavailable." : "No outputs yet.")]),
    unavailable && results.length ? empty("Results may be incomplete.") : null,
  ].filter(Boolean));
}
let activityFilter = "all";
$("activity-filters").addEventListener("click", event => {
  const control = event.target.closest("[data-filter]");
  if (!control) return;
  activityFilter = control.dataset.filter;
  for (const item of $("activity-filters").querySelectorAll("button")) {
    item.setAttribute("aria-pressed", String(item === control));
  }
  renderActivity();
});
function renderActivity() {
  const value = overview && [overview.active.map(visibleJob), (overview.recent ?? []).map(visibleJob), overview.attention, overview.sources, overview.searchStatus, overview.searchUnavailable, overview.paused, overview.partial, overview.operation, overview.next, overview.summary, overview.dispatcher?.state, overview.dispatcher?.reason];
  text("observation", overview?.checkedAt ? `Last checked ${time(overview.checkedAt)}` : "Last check unavailable");
  update($("activity-body"), [value, overviewError, activityFilter], () => {
    if (!overview) return [empty(overviewError || "Checking workspace activity…")];
    const unavailable = overviewError || overview.partial;
    const active = overview.active.filter(job => job.state === "running");
    const waiting = overview.active.filter(job => job.state === "queued");
    const recent = overview.recent ?? [];
    const show = section => activityFilter === "all" || activityFilter === section;
    return [
      unavailable ? el("p", "chief-observation-warning", "Some activity is unavailable. Showing last confirmed records.") : null,
      show("active") ? el("div", "chief-dispatch", el("strong", "", dispatchLabel(overviewError ? undefined : overview.dispatcher)),
        overview.dispatcher?.reason && !overviewError ? el("p", "chief-meta", overview.dispatcher.reason) : null) : null,
      show("review") ? el("section", "chief-inspector-group", el("h3", "", "Needs your attention"),
        ...(overview.attention.length ? overview.attention.map(attentionRow) : [empty(unavailable ? "Review status unavailable." : "Nothing waiting for review.")])) : null,
      show("active") ? el("section", "chief-inspector-group", el("h3", "", "Now"),
        overview.operation ? empty("Agent setup in progress") : null,
        overview.searchUnavailable ? empty("Search status unavailable.") : overview.searchStatus?.state === "running" ? empty(overviewError ? "Search status unavailable." : "Business discovery running.") : null,
        active.length ? el("div", "chief-job-list", ...active.map(activityRow)) : empty(unavailable ? "Execution status unavailable." : "No job executing.")) : null,
      show("active") ? el("section", "chief-inspector-group", el("h3", "", "Next"),
        waiting.length ? el("div", "chief-job-list", ...waiting.slice(0, 3).map(activityRow)) : null,
        waiting.length > 3 ? link("View queued jobs", "/jobs?group=active", "ws-link") : null,
        overview.next ? (waiting.slice(0, 3).some(job => job.id === overview.next.id && job.agentId === overview.next.agentId) ? null : nextWork(overview.next))
          : empty(unavailable ? "Schedule status unavailable." : "No future work scheduled.")) : null,
      show("history") ? el("section", "chief-inspector-group", el("h3", "", "Recent results"),
        recent.length ? el("div", "chief-job-list", ...recent.slice(0, 3).map(activityRow)) : empty(unavailable ? "Results unavailable." : "No completed jobs recorded."),
        recent.length > 3 ? link("View all jobs", "/jobs?group=finished", "ws-link") : null,
        !unavailable ? completedChart(overview.summary) : null,
        overview.summary?.undated > 0 ? empty(`${overview.summary.undated} older ${overview.summary.undated === 1 ? "job has" : "jobs have"} no recorded finish time.`) : null) : null,
      ...(show("history") ? sourceDisclosure(uniqueSources(overview.sources), overview.searchStatus) : []),
    ].filter(Boolean);
  });
}

function renderChats() {
  const query = $("chat-search").value.trim().toLocaleLowerCase();
  if (!overviewError && !overview?.conversationsUnavailable) chatPages.update(overview);
  const page = chatPages.page(showingArchived);
  const list = page.rows.filter(chat => chat.title.toLocaleLowerCase().includes(query));
  update($("conversations"), [list, query, chatId, Boolean(overview), overviewError, showingArchived, page.next, page.loading, page.error], () => {
    if (!overview) return [empty(overviewError || "Loading chats…")];
    const rows = list.length ? el("ul", "chief-chat-list", ...list.map(chat => {
      const item = focusKey(link("", chatUrl(chat.id), "chief-chat-link"), `chat-${chat.id}`);
      item.append(el("strong", "", chat.title), el("span", "chief-meta", time(chat.updatedAt)));
      if (chat.id === chatId) item.setAttribute("aria-current", "page");
      return el("li", "", item);
    })) : empty(query ? page.next ? "No matching loaded chats." : "No matching chats." : showingArchived ? "No archived conversations." : "No conversations yet.");
    const more = focusKey(button(page.loading ? "Loading older chats…" : "Load older chats", () => void chatPages.load(showingArchived), "chief-control"), "older-chats");
    more.disabled = page.loading;
    return [rows, page.error ? empty(page.error) : null, page.next ? more : null].filter(Boolean);
  });
}

function createTurn(message) {
  const node = el("article", "chief-turn");
  node.setAttribute("aria-label", "Message and response");
  const stamp = el("time", "chief-date-stamp", dateStamp(message.createdAt));
  stamp.dateTime = new Date(message.createdAt).toISOString();
  stamp.title = time(message.createdAt);
  const owner = el("div", "chief-bubble", message.text);
  owner.title = time(message.createdAt);
  const authorAvatar = el("span", "chief-avatar");
  authorAvatar.setAttribute("aria-hidden", "true");
  const author = el("h2", "", "Chief of Staff");
  const activity = createRunActivity(`chief-of-staff/${message.jobId || `chief-chat-${message.id}`}`);
  const answer = el("div", "chief-answer");
  const qualifier = el("p", "chief-meta chief-provisional-label");
  qualifier.hidden = true;
  const received = el("div", "chief-received", qualifier, answer);
  received.hidden = true;
  const copyLabel = el("span", "chief-copy-label", "Copy");
  const turn = { node, stamp, author, authorAvatar, activity, answer, qualifier, received, partial: "", raw: "", output: "" };
  const copy = focusKey(button(el("span", "chief-copy-content", glyph("copy"), copyLabel), async () => {
    const result = await copyJob(turn.raw);
    announce(result);
    copyLabel.textContent = result === "Copied." ? "Copied" : "Copy";
    clearTimeout(turn.copyTimer);
    turn.copyTimer = setTimeout(() => { copyLabel.textContent = "Copy"; }, 2000);
  }, "chief-control chief-copy"), `copy-${message.id}`);
  const details = el("div", "chief-turn-details");
  copy.hidden = true;
  node.append(stamp, el("div", "chief-owner", message.sender && message.sender !== "You" ? el("p", "chief-meta", message.sender) : null, owner),
    el("article", "chief-response",
      el("header", "chief-byline", authorAvatar, author), activity.element, received, copy, details));
  return Object.assign(turn, { copy, details });
}

function renderAnswer(turn, output, sources) {
  const signature = JSON.stringify([output, sources]);
  if (turn.output === signature) return;
  turn.output = signature;
  const draft = el("div", "");
  renderJobDraft(draft, output, sources);
  const oldNodes = [...turn.answer.childNodes];
  const newNodes = [...draft.childNodes];
  let prefix = 0;
  while (prefix < oldNodes.length && prefix < newNodes.length && oldNodes[prefix].isEqualNode(newNodes[prefix])) prefix++;
  const focused = document.activeElement;
  const focusedBlock = oldNodes.findIndex(node => node.contains(focused));
  for (const node of oldNodes.slice(prefix)) node.remove();
  turn.answer.append(...newNodes.slice(prefix));
  if (focusedBlock >= prefix && !focused.isConnected) {
    const block = turn.answer.childNodes[focusedBlock];
    const match = [block, ...(block?.querySelectorAll("a, button, [tabindex]") ?? [])]
      .find(node => node?.isEqualNode(focused));
    turn.answer.tabIndex = -1;
    (match || turn.answer).focus({ preventScroll: true });
  }
}

function renderTurn(turn, message) {
  const lastLabel = message.currentActivity ?? message.activity.at(-1)?.label ?? "";
  const recovering = message.state === "running" && /recovery/i.test(lastLabel);
  const observed = overview?.active.find(job => job.id === message.jobId && job.agentId === "chief-of-staff");
  const stale = (message.state === "running" && (!observed || !confirmedRunning(observed))) ||
    (["queued", "running"].includes(message.state) && Boolean(conversationError || overviewError));
  const active = message.state === "running" && !stale;
  const final = message.state === "succeeded" && message.output;
  if (typeof message.partialOutput === "string" && message.partialOutput) turn.partial = message.partialOutput;
  const provisional = !final && turn.partial;
  const state = stale ? "unconfirmed" : active && provisional && !recovering ? "streaming"
    : message.proposal ? "needs_review" : message.state;
  const heading = state === "unconfirmed" ? "Execution unconfirmed"
    : state === "needs_review" ? (message.proposal ? "Worker proposal needs review" : label(state))
    : state === "queued" ? "Waiting to start"
    : state === "streaming" ? "Answering"
    : state === "succeeded" ? "Response completed"
    : recovering ? "Checking recovery…"
    : active && lastLabel ? lastLabel : label(state);
  turn.activity.update({
    state, label: heading, events: message.activity,
    startedAt: message.startedAt, finishedAt: message.finishedAt,
    lastObservedAt: message.lastObservedAt, attempts: message.attempts, subagents: message.subagents,
    outputLink: agentsWorkspace ? { label: "View job record", href: jobPath("chief-of-staff", message.jobId) } : undefined,
    waiting: !final && !provisional && (state === "queued" || active && !recovering && /waiting for response/i.test(lastLabel)),
  });
  const profile = overview?.profile;
  const name = profile?.name || "Chief of Staff";
  if (turn.author.textContent !== name) turn.author.textContent = name;
  avatar(turn.authorAvatar, name, profile?.avatar);
  const output = final ? (message.worker || message.proposal ? message.output.replace(/^```worker-proposal[ \t]*\r?\n[^\r\n]+\r?\n```[ \t]*$/gm, "").trim() : message.output)
    : provisional || "";
  turn.raw = final ? message.output : output;
  turn.received.hidden = !output;
  turn.qualifier.hidden = !provisional;
  turn.qualifier.textContent = stale ? "Last observed provisional response · Execution unconfirmed" :
    ["failed", "succeeded", "needs_review"].includes(state) ? "Provisional response · No committed result" : "Provisional response";
  renderAnswer(turn, output, message.sources);
  turn.copy.hidden = !output || ["queued", "running", "streaming"].includes(state);
  if (turn.copy.hidden && document.activeElement === turn.copy) {
    turn.answer.tabIndex = -1;
    turn.answer.focus({ preventScroll: true });
  }
  const proposal = message.worker ? el("div", "chief-approval",
    el("div", "", el("strong", "", "Agent created"), el("p", "chief-meta", message.worker.name)),
    focusKey(link("View agent", `/agents/${encodeURIComponent(message.worker.id)}`, "button button-quiet"), `worker-${message.id}`))
    : message.proposal && message.jobId ? el("div", "chief-approval",
    el("div", "", el("strong", "", "Worker proposal"), el("p", "chief-meta", "Review the proposed role and spending limits.")),
    focusKey(link("Review proposal", `${proposalPath(message.jobId)}?chat=${encodeURIComponent(chatId)}`, "button button-quiet"), `proposal-${message.id}`)) : null;
  const focusedDecision = turn.details.contains(document.activeElement);
  const delegations = (message.delegations ?? []).map(row => {
    const labels = { pending: "Assignment pending confirmation", queued: "Assignment queued", running: "Worker is working", waiting: "Waiting · Needs attention", succeeded: "Worker completed", failed: "Worker failed", blocked: "Assignment blocked", unconfirmed: "Worker status unavailable" };
    const kind = row.requestedBy === "owner" ? "Owner instruction" : row.parentId ? "Revision" : null;
    const followupStates = { pending: "pending confirmation", queued: "queued", running: "running", waiting: "waiting · Needs attention", succeeded: "completed", failed: "failed", blocked: "blocked", unconfirmed: "status unavailable" };
    const status = row.ownerResolved ? `Resolved by owner · ${row.state === "succeeded" ? "Marked succeeded" : "Marked failed"}`
      : kind ? `${kind} ${followupStates[row.state] ?? "status unavailable"}` : labels[row.state] ?? "Status unavailable";
    const details = el("details", "", el("summary", "chief-meta", kind ? `${kind} details` : "Assignment details"),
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
        files.length ? el("div", "chief-meta", "Recorded Worker file writes · Contents verified when opened",
          ...files.map(file => el("div", "", focusKey(link(file.path, fileWorkPath(file)), `delegated-file-${row.id}-${file.path}`))))
          : row.outputs?.status === "unavailable" ? el("p", "chief-meta", "Worker output references unavailable.") : null),
      row.workerConversationId ? focusKey(link(`View ${row.workerName} conversation`,
        `/agents?bot=${encodeURIComponent(row.workerId)}&chat=${encodeURIComponent(row.workerConversationId)}`, "button button-quiet"), `delegation-${row.id}`) : null);
  });
  update(turn.details, [message.error, message.worker, message.proposal, message.delegations], () => [
    message.error ? el("p", "chief-turn-error", message.error) : null,
    proposal,
    ...delegations,
  ].filter(Boolean));
  turn.details.hidden = !message.error && !proposal && !delegations.length;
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

function renderConversation() {
  const anchor = rememberScrollAnchor();
  const messages = conversation?.messages ?? [];
  const heading = $("thread-heading");
  heading.hidden = !conversation;
  const relatedId = conversation?.workSession?.relatedConversationId;
  relatedChat.hidden = !relatedId;
  if (relatedId) relatedChat.href = chatUrl(relatedId);
  text("conversation-title", conversation?.title || "Conversation");
  text("header-conversation", conversation?.title || "");
  $("header-conversation").hidden = !conversation;
  $("header-conversation").title = conversation?.title || "";
  $("rename-open").hidden = !conversation || conversation.archived;
  $("archive-open").hidden = !conversation || conversation.archived;
  $("unarchive").hidden = !conversation?.archived;
  syncConversationMenu();
  $("earlier").hidden = !earlierCursor;
  $("earlier").disabled = loadingEarlier;
  $("welcome").hidden = Boolean(messages.length);
  const profile = overview?.profile;
  let welcome = "What can I help with?";
  if (conversationError && !conversation) welcome = "Couldn’t load this conversation.";
  else if (chatId && !conversation) welcome = "Opening conversation…";
  else if (!overview) welcome = overviewError ? "Couldn’t load your workspace." : "Checking your workspace…";
  else if (!profile) welcome = overview.partial ? "Chief of Staff status unavailable." : "Set up your Chief of Staff.";
  else if (conversation?.archived) welcome = "This conversation is archived.";
  text("welcome-title", welcome);
  text("welcome-description", !profile && overview && !overview.partial ? "Start with a Chief of Staff to bring your team and business updates together." : profile?.description || "");
  $("setup").hidden = !overview || Boolean(profile) || overview.partial || Boolean(overviewError);
  $("prompts").hidden = !profile || Boolean(conversation?.archived || conversationError || (chatId && !conversation));
  const history = $("history");
  const nearBottom = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 80;
  const first = !turnNodes.size;
  let changed = false;
  const today = new Date().toDateString();
  const refreshDates = today !== stampDay;
  stampDay = today;
  const ids = new Set(messages.map(message => message.id));
  for (const [id, turn] of turnNodes) {
    if (!ids.has(id)) {
      turn.node.remove();
      clearTimeout(turn.copyTimer);
      turnNodes.delete(id);
      changed = true;
    }
  }
  for (const [index, message] of messages.entries()) {
    let turn = turnNodes.get(message.id);
    if (!turn) {
      turn = createTurn(message);
      if (!first && nearBottom) turn.node.classList.add("chief-turn-arriving");
      turnNodes.set(message.id, turn);
    }
    const { node, stamp } = turn;
    const previous = messages[index - 1];
    if (refreshDates) {
      const displayDate = dateStamp(message.createdAt);
      if (stamp.textContent !== displayDate) stamp.textContent = displayDate;
    }
    stamp.hidden = Boolean(previous && new Date(previous.createdAt).toDateString() === new Date(message.createdAt).toDateString()
      && message.createdAt - previous.createdAt < 30 * 60000);
    if (history.children[index] !== node) {
      history.insertBefore(node, history.children[index] ?? null);
      changed = true;
    }
    const observed = overview?.active.find(job => job.agentId === "chief-of-staff" && job.id === message.jobId);
    const signature = JSON.stringify([visibleJob(message), Boolean(conversationError || overviewError), observed?.fresh, profile?.name, profile?.avatar]);
    if (rendered.get(node) !== signature) {
      renderTurn(turn, message);
      rendered.set(node, signature);
      changed = true;
    }
  }
  if (changed) restoreScrollAnchor(anchor, nearBottom || first);
  if (agentsWorkspace && !restoredAgentsScroll && chatId && messages.length) {
    restoredAgentsScroll = true;
    try {
      const saved = sessionStorage.getItem(`archipelago.agents.scroll:${chatId}`);
      if (saved !== null) { scroll.scrollTop = Number(saved); syncScrollEdge(); }
    } catch {}
  }
  const last = messages.at(-1);
  if (last) {
    const state = turnNodes.get(last.id).activity.element.dataset.state;
    const transition = `${last.id}:${state}`;
    if (lastResponseAnnouncement !== transition) {
      lastResponseAnnouncement = transition;
      announce(state === "unconfirmed" ? "Execution status unconfirmed. Showing the last recorded activity." :
        state === "streaming" ? "A provisional response is available." :
        state === "running" ? "Response started." :
        state === "succeeded" ? "Response completed." : label(state));
    }
  }
  renderComposer();
}

function renderNotice() {
  const message = [overviewError, conversationError, overview?.partial ? "Some workspace records are unavailable." : ""].filter(Boolean).join(" ");
  text("notice-text", message);
  $("notice").hidden = !message;
}

function renderComposer() {
  modelPicker.update(overviewError ? null : overview?.composerModels, {
    locked: !overview?.profile || Boolean(pending || busy || conversation?.archived),
    pending,
  });
  const unavailable = !overview?.profile || overview.paused || overview.canSend === false || Boolean(overviewError || conversationError || (chatId && !conversation) || conversation?.archived);
  const waitingHere = pendingHere();
  $("pending").hidden = !pending;
  $("retry").hidden = !waitingHere || busy;
  $("retry").disabled = !overview?.profile || overview.paused || Boolean(overviewError);
  $("recover-link").hidden = !pending || waitingHere;
  if (pending) {
    $("recover-link").href = chatUrl(pending.chatId, pending.automatic);
    text("pending-text", busy ? "Submitting your message…" : waitingHere
      ? "Submission not yet confirmed. Retry uses the same message ID." : "A message in another chat is awaiting confirmation.");
  }
  editor.readOnly = Boolean(pending || busy);
  editor.disabled = unavailable && !waitingHere;
  const mode = $("work-mode");
  const models = overview?.composerModels;
  const provider = modelPicker.selection?.provider ?? models?.defaultProvider;
  const planOnly = provider === "chatgpt" || (!modelPicker.selection && provider === "openai" &&
    !models.options.some(option => option.provider === "openai" && option.state === "available") &&
    models.options.some(option => option.provider === "chatgpt" && option.state === "available"));
  mode.disabled = editor.disabled || editor.readOnly || planOnly;
  if (pending) mode.value = pending.workMode ?? "text";
  else if (planOnly) mode.value = "text";
  const active = conversation?.messages.some(message => message.state === "running" || message.state === "queued");
  $("send").disabled = unavailable || !modelPicker.available || busy || Boolean(pending) || (!automatic && Boolean(active)) || !editor.value.trim();
  $("new").disabled = !overview?.profile || Boolean(pending) || busy || creatingChat;
  const hint = conversation?.archived ? "This chat is read-only." : overview?.paused ? "Work is paused." :
    overview?.canSend === false ? "Connect an inference provider to send a message." :
    overview?.profile && !modelPicker.available ? "Choose an available model to send a message." :
    planOnly ? "ChatGPT plan · Text replies. Authorized work requires a bounded paid model." :
    active ? automatic ? "Unrelated work can start a new chat. Related work waits for the current response." : "Draft a follow-up while the response finishes."
      : $("work-mode").value === "files" ? "Authorized work, research, Gmail and Worker assignments · Approved limits apply."
      : automatic ? "Automatic chats · Select a chat to continue it directly." : "Selected chat · Messages stay here.";
  text("composer-hint", hint);
  $("composer-hint").hidden = !hint;
  $("new-open").disabled = $("new").disabled;
  if (busy || pending) $("previous").disabled = $("next").disabled = true;
  $("prompt-menu").hidden = editor.disabled || editor.readOnly;
  syncComposerPlacement();
}

function syncComposerPlacement() {
  const footer = $("footer");
  const welcome = $("welcome");
  const inline = !agentsWorkspace && !compactHeader.matches && !welcome.hidden && Boolean(overview?.profile) && !pending && !busy;
  if (inline === (footer.parentElement === welcome)) return;
  const focused = footer.contains(document.activeElement) ? document.activeElement : null;
  const anchor = rememberScrollAnchor();
  const follow = followsLatest;
  const page = document.querySelector(".chief-page");
  if (inline) welcome.insertBefore(footer, $("prompts"));
  else page.insertBefore(footer, $("announcement"));
  page.classList.toggle("has-inline-composer", inline);
  if (focused) focused.focus({ preventScroll: true });
  restoreScrollAnchor(anchor, follow);
}
compactHeader.addEventListener("change", syncComposerPlacement);

async function refresh() {
  clearTimeout(pollTimer);
  if (currentRefresh) {
    refreshAgain = true;
    return currentRefresh;
  }
  const requestedChat = chatId;
  currentRefresh = (async () => {
    const [summary, thread] = await Promise.allSettled([
      get("/api/chief/overview"),
      requestedChat ? (uuidPattern.test(requestedChat)
        ? get(`/api/chief/conversations/${encodeURIComponent(requestedChat)}`)
        : Promise.reject(new Error("Invalid conversation ID."))) : Promise.resolve(null),
    ]);
    if (summary.status === "fulfilled") {
      const previous = overview;
      overview = summary.value;
      if (overview.searchUnavailable && previous?.sources?.length) {
        overview.sources = previous.sources;
        overview.searchStatus = previous.searchStatus;
      }
      overviewError = "";
      document.dispatchEvent(new CustomEvent("chief-overview", { detail: overview }));
      if (!chatId && automatic && !pending && !profileRequested && overview.conversations.length) {
        selectChat(overview.conversations[0].id);
        refreshAgain = true;
      }
    } else {
      overviewError = "Couldn’t refresh workspace status.";
      document.dispatchEvent(new CustomEvent("chief-overview", { detail: overview ? { ...overview, active: [], operation: undefined,
        searchStatus: null, partial: true, stale: true } : null }));
    }
    if (requestedChat === chatId) {
      if (thread.status === "fulfilled") {
        const incoming = thread.value;
        if (incoming && earlierMessages.length) {
          const messages = new Map([...earlierMessages, ...(conversation?.messages ?? []), ...incoming.messages].map(item => [item.id, item]));
          conversation = { ...incoming, messages: [...messages.values()].sort((a, b) => a.createdAt - b.createdAt) };
        } else {
          conversation = incoming;
          earlierCursor = incoming?.next;
        }
        conversationError = "";
        if (pending && pending.chatId === chatId && conversation?.messages.some(message => message.id === pending.id)) {
          if (editor.value === pending.text) {
            editor.value = "";
            resizeEditor();
          }
          saveDraft(pending.chatId, "");
          if (pending.create) saveDraft("new", "");
          setPending(null);
          error("send-error");
          chiefChanged();
        }
      } else conversationError = "Couldn’t refresh this conversation.";
    }
    renderOverview();
    renderConversation();
    renderNotice();
  })();
  try {
    await currentRefresh;
  } finally {
    currentRefresh = null;
    if (refreshAgain) {
      refreshAgain = false;
      if (!document.hidden) void refresh();
    } else schedule();
  }
}

function schedule() {
  clearTimeout(pollTimer);
  if (document.hidden) return;
  const active = overview?.active.some(job => job.state === "running" || job.state === "queued") ||
    conversation?.messages.some(message => message.state === "running" || message.state === "queued") ||
    overview?.searchStatus?.state === "running" || overview?.operation || pending;
  pollTimer = setTimeout(refresh, overviewError || conversationError ? 5000 : active ? 1000 : 10000);
}

function selectChat(id) {
  chatId = id;
  conversation = null;
  earlierMessages = [];
  earlierCursor = undefined;
  conversationError = "";
  history.replaceState(null, "", chatUrl(id, automatic));
  restoreDraft();
  renderConversation();
}

async function sendMessage() {
  if (busy || !overview?.profile || overview.paused || overviewError || (!pending && $("send").disabled)) return;
  if (pending && !pendingHere()) return;
  const request = pending || { id: crypto.randomUUID(), chatId: automatic ? chatId : chatId || crypto.randomUUID(),
    text: editor.value.trim(), automatic, create: !automatic && !chatId, modelSelection: modelPicker.selection, workMode: $("work-mode").value };
  if (!request.text) return;
  setPending(request);
  busy = true;
  error("send-error");
  renderComposer();
  try {
    if (request.create && conversation?.id !== request.chatId) {
      await post("/conversations", { id: request.chatId });
      if (chatId !== request.chatId) selectChat(request.chatId);
    }
    const accepted = await post(request.automatic ? "/conversations/messages" : `/conversations/${encodeURIComponent(request.chatId)}/messages`,
      { id: request.id, text: request.text, modelSelection: request.modelSelection, workMode: request.workMode,
        ...(request.automatic ? { contextConversationId: request.chatId } : {}) });
    saveDraft(request.chatId || "new", "");
    if (request.create) saveDraft("new", "");
    setPending(null);
    if (accepted.conversationId !== chatId) selectChat(accepted.conversationId);
    editor.value = "";
    resizeEditor();
    announce("Message accepted.");
    chiefChanged();
    await refresh();
    scroll.scrollTop = scroll.scrollHeight;
  } catch (failure) {
    if (!pending) {
      error("send-error");
    } else if ((failure.status >= 400 && failure.status < 500 && failure.status !== 409 && !/could not confirm/i.test(failure.message)) ||
        (failure.status === 409 && /connect an inference provider/i.test(failure.message))) {
      setPending(null);
      editor.value = request.text;
      saveDraft(chatId || "new", request.text);
      error("send-error", failure.message);
    } else {
      error("send-error", "The message may have been accepted. Check the conversation or retry the same message.");
    }
    await refresh();
  } finally {
    busy = false;
    renderComposer();
    if (!pending && !editor.disabled) editor.focus({ preventScroll: true });
  }
}

function resizeEditor() {
  editor.style.height = "auto";
  editor.style.height = `${editor.scrollHeight}px`;
  renderComposer();
}

let editorMeasure;
let editorResizeFrame;
new ResizeObserver(([entry]) => {
  const measure = `${entry.contentRect.width}:${getComputedStyle(editor).fontSize}`;
  if (measure === editorMeasure) return;
  editorMeasure = measure;
  cancelAnimationFrame(editorResizeFrame);
  editorResizeFrame = requestAnimationFrame(resizeEditor);
}).observe(editor);

const activityDialog = $("activity-dialog");
const cardDialog = $("card-dialog");
const card = $("card");
const layout = $("layout");
let cardWanted = true;
let cardExplicit = false;
let activityOrigin;
let reopenCard = false;
const cardFits = () => !agentsWorkspace && matchMedia("(min-width: 1280px)").matches && layout.clientWidth >= 600 + 392;
let lastCardWide = cardFits();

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
    cardDialog.showModal();
  }
  if (!cardDialog.open && card.parentElement !== layout) layout.insertBefore(card, activityDialog);
  const show = Boolean(overview?.profile) && (cardDialog.open || (wide && cardWanted && !activityDialog.open));
  card.hidden = !show;
  const docked = layout.classList.contains("has-profile");
  layout.classList.toggle("has-profile", wide && show && !cardDialog.open);
  $("card-open").setAttribute("aria-expanded", String(show));
  if (changedWidth && focused) {
    if (show) requestAnimationFrame(() => focused.focus({ preventScroll: true }));
    else $("card-open").focus({ preventScroll: true });
  }
  if (docked !== layout.classList.contains("has-profile")) restoreScrollAnchor(anchor, follow);
}

function toggleCard() {
  if (cardFits()) {
    if (activityDialog.open) {
      cardWanted = true;
      activityDialog.close();
    } else cardWanted = !cardWanted;
    cardExplicit = cardWanted;
    syncCard();
  } else if (cardDialog.open) cardDialog.close();
  else if (overview?.profile) {
    cardExplicit = true;
    $("card-slot").append(card);
    card.hidden = false;
    cardDialog.showModal();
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
    if (cardFits()) {
      dialog.show();
      const anchor = rememberScrollAnchor();
      const follow = followsLatest;
      layout.classList.add("has-inspector");
      restoreScrollAnchor(anchor, follow);
      dialog.querySelector("[data-chief-close]").focus({ preventScroll: true });
    } else dialog.showModal();
    $("activity-open").setAttribute("aria-expanded", "true");
    syncCard();
  } else dialog.showModal();
}

function syncInspector() {
  if (activityDialog.open) {
    const inline = cardFits();
    if (inline !== layout.classList.contains("has-inspector")) {
      const focused = activityDialog.contains(document.activeElement) ? document.activeElement : null;
      activityDialog.close();
      layout.classList.toggle("has-inspector", inline);
      if (inline) activityDialog.show();
      else activityDialog.showModal();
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

function openProfile() {
  const profile = overview?.profile;
  if (!profile) return;
  $("profile-name").value = profile.name;
  $("profile-description").value = profile.description || "";
  $("profile-preference").value = profile.preference || "";
  $("avatar-file").value = "";
  profileAvatar = profile.avatar || "initials";
  error("profile-error");
  renderProfileAvatar();
  openDialog("profile");
}

function renderProfileAvatar() {
  avatar($("avatar-preview"), $("profile-name").value, profileAvatar);
  for (const item of $("avatar-options").children) {
    avatar(item.firstElementChild, $("profile-name").value, item.dataset.preset);
    item.setAttribute("aria-pressed", String(profileAvatar === item.dataset.preset));
  }
}

async function readAvatar(file) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error("Choose a PNG, JPEG or WebP under 5 MB.");
  }
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Couldn’t read the image."));
    reader.readAsDataURL(file);
  });
  {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 16000000) throw new Error("Choose an image under 16 megapixels.");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const context = canvas.getContext("2d");
    const size = Math.min(image.naturalWidth, image.naturalHeight);
    context.beginPath();
    context.arc(48, 48, 48, 0, Math.PI * 2);
    context.clip();
    context.drawImage(image, (image.naturalWidth - size) / 2, (image.naturalHeight - size) / 2, size, size, 0, 0, 96, 96);
    return canvas.toDataURL("image/png");
  }
}

function openEdit(mode) {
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

for (const control of document.querySelectorAll("[data-chief-close]")) {
  control.addEventListener("click", () => control.closest("dialog").close());
}
$("profile-open").addEventListener("click", openProfile);
$("card-edit").addEventListener("click", openProfile);
$("card-open").addEventListener("click", toggleCard);
$("card-close").addEventListener("click", () => {
  cardWanted = false;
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
    const target = conversation?.[targetId];
    if (target && !pending && !busy) location.assign(chatUrl(target));
  });
}
$("conversations-open").addEventListener("click", () => openDialog("conversations"));
$("activity-open").addEventListener("click", event => {
  if (compactHeader.matches) $("conversation-menu").open = false;
  if (activityDialog.open) activityDialog.close();
  else openDialog("activity", event.currentTarget);
});
$("chat-search").addEventListener("input", renderChats);
$("archived-toggle").addEventListener("click", () => {
  showingArchived = !showingArchived;
  $("archived-toggle").setAttribute("aria-pressed", String(showingArchived));
  text("archived-toggle", showingArchived ? "Active chats" : "Archived");
  renderChats();
});
$("unarchive").addEventListener("click", async () => {
  if (!conversation?.archived || $("unarchive").disabled) return;
  $("unarchive").disabled = true;
  try {
    await post("/conversations", { id: chatId, archive: false });
    chiefChanged();
    await refresh();
  } catch {
    error("send-error", "Couldn’t restore the conversation. Try again.");
  } finally { $("unarchive").disabled = false; }
});
$("refresh").addEventListener("click", refresh);
$("earlier").addEventListener("click", async () => {
  if (loadingEarlier || !earlierCursor || !chatId || !conversation) return;
  loadingEarlier = true;
  $("earlier").disabled = true;
  try {
    const page = await get(`/api/chief/conversations/${encodeURIComponent(chatId)}?before=${encodeURIComponent(earlierCursor)}`);
    earlierMessages = [...page.messages, ...earlierMessages];
    earlierCursor = page.next;
    const messages = new Map([...earlierMessages, ...conversation.messages].map(item => [item.id, item]));
    conversation = { ...conversation, messages: [...messages.values()].sort((a, b) => a.createdAt - b.createdAt) };
    renderConversation();
  } catch {
    error("send-error", "Couldn’t load earlier messages. Try again.");
  } finally {
    loadingEarlier = false;
    $("earlier").disabled = false;
  }
});
$("retry").addEventListener("click", sendMessage);
$("work-mode").addEventListener("change", renderComposer);
$("rename-open").addEventListener("click", () => { $("conversation-menu").open = false; openEdit("rename"); });
$("archive-open").addEventListener("click", () => { $("conversation-menu").open = false; openEdit("archive"); });
$("composer").addEventListener("submit", event => { event.preventDefault(); void sendMessage(); });
editor.addEventListener("input", () => {
  saveDraft(chatId || "new", editor.value);
  resizeEditor();
});
editor.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (!$("send").disabled) $("composer").requestSubmit();
  }
});
for (const prompt of document.querySelectorAll("[data-prompt]")) {
  prompt.addEventListener("click", () => {
    if (editor.disabled || editor.readOnly) return;
    editor.value = prompt.dataset.prompt;
    saveDraft(chatId || "new", editor.value);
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
  if (event.key !== "Escape") return;
  for (const menu of [$("conversation-menu"), $("prompt-menu")]) {
    if (!menu.open) continue;
    menu.open = false;
    menu.querySelector("summary").focus();
  }
});

for (const preset of presets) {
  const control = button("", () => {
    avatarRead++;
    $("profile-save").disabled = false;
    $("avatar-file").value = "";
    profileAvatar = preset;
    error("profile-error");
    renderProfileAvatar();
  }, "chief-avatar-option");
  control.dataset.preset = preset;
  control.setAttribute("aria-label", `${preset[0].toUpperCase()}${preset.slice(1)} avatar`);
  const icon = el("span", "chief-avatar");
  icon.setAttribute("aria-hidden", "true");
  control.append(icon);
  $("avatar-options").append(control);
}
$("profile-name").addEventListener("input", renderProfileAvatar);
async function chooseImage(load) {
  const revision = ++avatarRead;
  $("profile-save").disabled = true;
  error("profile-error");
  try {
    const image = await readAvatar(await load());
    if (revision === avatarRead) {
      profileAvatar = image;
      renderProfileAvatar();
    }
  } catch (failure) {
    if (revision === avatarRead) error("profile-error", failure.message || "Couldn’t read this image.");
  } finally {
    if (revision === avatarRead) {
      $("profile-save").disabled = false;
      $("avatar-file").value = "";
    }
  }
}
$("avatar-file").addEventListener("change", event => {
  const file = event.target.files[0];
  if (file) void chooseImage(() => file);
});
$("avatar-illustration").addEventListener("click", () => chooseImage(async () => {
  const response = await fetch("/art/chief-avatar.png", { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("Couldn’t load the illustrated avatar. Choose another avatar or try again.");
  return response.blob();
}));
$("profile-dialog").addEventListener("close", () => {
  avatarRead++;
  $("profile-save").disabled = false;
  if (agentsWorkspace && $("profile-open").getClientRects().length) $("profile-open").focus({ preventScroll: true });
  else if (card.hidden) $("card-open").focus({ preventScroll: true });
  const url = new URL(location.href);
  if (url.searchParams.has("profile")) {
    url.searchParams.delete("profile");
    history.replaceState(null, "", url);
  }
});
$("profile-form").addEventListener("submit", async event => {
  event.preventDefault();
  const name = $("profile-name").value.trim();
  if (!name || $("profile-save").disabled) return;
  $("profile-save").disabled = true;
  error("profile-error");
  try {
    const profile = await post("/profile", {
      name, avatar: profileAvatar, description: $("profile-description").value.trim(), preference: $("profile-preference").value.trim(),
    });
    overview = { ...overview, profile };
    chiefChanged();
    renderOverview();
    $("profile-dialog").close();
    await refresh();
  } catch (failure) {
    error("profile-error", failure.message || "Couldn’t save the profile.");
  } finally {
    $("profile-save").disabled = false;
  }
});
$("edit-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!conversation || $("edit-save").disabled) return;
  const archive = editMode === "archive";
  const title = $("title-input").value.trim();
  if (!archive && !title) return;
  $("edit-save").disabled = true;
  error("edit-error");
  try {
    await post("/conversations", { id: chatId, ...(archive ? { archive: true } : { title }) });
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

document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearTimeout(pollTimer);
  else void refresh();
});
window.addEventListener("focus", refresh);
window.addEventListener("pagehide", () => {
  clearTimeout(pollTimer);
  if (agentsWorkspace && chatId) try { sessionStorage.setItem(`archipelago.agents.scroll:${chatId}`, String(scroll.scrollTop)); } catch {}
});
window.addEventListener("pageshow", event => { if (event.persisted) void refresh(); });
if (window.visualViewport) {
  const fitViewport = () => {
    if (window.visualViewport.scale === 1) layout.style.setProperty("--chief-viewport", `${window.visualViewport.height}px`);
    else layout.style.removeProperty("--chief-viewport");
  };
  window.visualViewport.addEventListener("resize", fitViewport);
  fitViewport();
}

if (location.hash === "#agents") location.replace("/agents");
if (location.hash === "#revenue-goals") location.replace("/finance?tab=goals");
if (pendingHere()) {
  if (!chatId && pending.chatId) selectChat(pending.chatId);
  editor.value = pending.text;
  resizeEditor();
} else restoreDraft();
void refresh();
