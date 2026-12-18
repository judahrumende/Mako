import { el, jobEvidenceNotices, link, ownerResolutionLabel, workspaceIcon as icon } from "./workspace-ui.js";
import { label, meta } from "./workspace-library.js";

const states = {
  queued: "activity", running: "activity", streaming: "compose", succeeded: "check",
  failed: "alert", needs_review: "alert", unconfirmed: "alert",
};
const eventIcons = { file: "document", search: "search", writing: "compose", result: "check", warning: "alert" };
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function executionPresentation(record, { stale = false, paused = false } = {}) {
  const conversation = Array.isArray(record.activity);
  const events = conversation ? record.activity : record.events ?? [];
  const recordedActivity = conversation ? record.currentActivity : record.activity;
  const active = record.state === "running" || record.state === "queued";
  const unconfirmed = active && (stale || record.state === "running" && record.fresh !== true);
  const pendingAssignment = conversation && record.jobExists === false && record.delegation && record.state === "queued";
  const scheduled = record.state === "queued" && new Date(record.dueAt).getTime() > Date.now();
  const hasCommittedOutput = record.state === "succeeded" && (record.hasCommittedOutput ?? Boolean(record.output?.trim()));
  const committed = hasCommittedOutput && Boolean(record.output?.trim());
  const provisional = !committed && Boolean(record.partialOutput);
  const provisionalStale = record.staleEvidence?.includes("partialOutput") || record.evidenceAvailability?.partialOutput === "unavailable";
  const activity = recordedActivity === "Writing response" && provisionalStale ? "Current activity unavailable" : recordedActivity;
  const recovering = record.state === "running" && /recovery/i.test(activity || "");
  const state = unconfirmed ? "unconfirmed"
    : record.state === "running" && provisional && !provisionalStale && activity === "Writing response" ? "streaming"
    : conversation && record.proposal ? "needs_review" : record.state;
  const waiting = !committed && !provisional && !recovering && !pendingAssignment && (state === "queued" && !scheduled && !paused || state === "running" && activity === "Waiting for response");
  const label = ownerResolutionLabel(record) ?? {
    unconfirmed: conversation ? "Execution unconfirmed" : "Status unconfirmed",
    queued: pendingAssignment ? "Assignment pending confirmation" : scheduled ? "Scheduled" : paused ? "Queued · Agent paused or needs review" : "Waiting to start",
    running: recovering ? "Checking recovery…" : activity || "Running",
    streaming: conversation ? "Answering" : "Writing response",
    succeeded: !hasCommittedOutput ? "Completed · No committed response" : conversation ? "Response completed" : "Completed",
    failed: conversation ? !record.jobExists && record.delegation ? "Assignment blocked" : "Couldn’t finish" : "Failed",
    needs_review: conversation && record.proposal ? "Worker proposal needs review" : "Needs review",
  }[state];
  const result = {
    kind: committed ? "committed" : provisional ? "provisional" : provisionalStale || hasCommittedOutput ? "unavailable" : "none",
    text: committed ? record.output : provisional ? record.partialOutput : "",
    qualifier: provisional ? provisionalStale ? "Last confirmed provisional response · Current evidence unavailable"
      : unconfirmed ? "Last observed provisional response · Execution unconfirmed"
      : "Provisional response · No committed result" : "",
  };
  return { state, label, events, waiting, scheduled, result, notices: jobEvidenceNotices(record),
    ownerResolved: record.ownerResolved, attempts: record.attempts, subagents: record.subagents,
    staleEvidence: record.staleEvidence, subagentsStale: record.staleEvidence?.includes("subagents"),
    startedAt: record.startedAt, finishedAt: record.finishedAt, lastObservedAt: record.lastObservedAt };
}

export function durationLabel(startedAt, endedAt) {
  if (startedAt == null || endedAt == null) return "";
  const milliseconds = new Date(endedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "";
  const seconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours ? `${hours}h` : "", minutes ? `${minutes}m` : "", `${seconds % 60}s`].filter(Boolean).join(" ");
}

export function runnerMark(provider) {
  const runner = String(provider ?? "").toLowerCase();
  const name = ["claude", "claude-code", "claude code"].includes(runner) ? "claude" : runner === "codex" ? "codex" : null;
  if (!name) return null;
  const mark = el("img", "ac-runner-icon");
  mark.src = `/design-system/assets/${name}.png`;
  mark.alt = name === "claude" ? "Claude Code" : "Codex";
  return mark;
}

export function providerLabel(provider) {
  return { openrouter: "OpenRouter", openai: "OpenAI API", chatgpt: "ChatGPT plan",
    "claude-code": "Claude Code", claude: "Claude Code", codex: "Codex" }[provider] ?? provider ?? "Runner unavailable";
}

function createSubagentCard(runKey, id) {
  const status = el("span", "ac-status ws-subagent-status");
  const mark = el("span", "ac-mark"); mark.setAttribute("aria-hidden", "true");
  const state = el("span");
  status.append(mark, state);
  const title = label("");
  title.classList.add("ws-subagent-title");
  const runner = el("span", "ws-subagent-runner");
  const provider = el("span", "ws-subagent-provider");
  provider.setAttribute("aria-hidden", "true");
  const model = el("span");
  runner.append(provider, model);
  const summary = el("summary", "ws-subagent-summary",
    el("span", "ws-subagent-heading", title, runner), status, icon("next", "ws-run-chevron"));
  const body = el("div", "ws-subagent-body");
  const card = el("details", "ws-subagent-card", summary, body);
  card.dataset.subagentId = id;
  const key = `archipelago.subagent:${runKey}:${id}`;
  try { card.open = sessionStorage.getItem(key) === "open"; } catch {}
  card.addEventListener("toggle", () => {
    try { sessionStorage.setItem(key, card.open ? "open" : "closed"); } catch {}
  });
  let signature;
  const section = (heading, ...content) => el("section", "ws-run-section", el("h3", "", heading), ...content);
  function update(child, parentState, stale) {
    const current = child.status === "running" && (stale || !["running", "streaming"].includes(parentState)) ? "unconfirmed" : child.status;
    const visual = {
      running: ["running", "Working", "ac-spinner"], succeeded: ["done", "Completed", "ph ph-check-circle"],
      failed: ["failed", "Failed", "ph ph-x-circle"], blocked: ["attention", "Blocked", "ph ph-warning-circle"],
      interrupted: ["cancelled", "Interrupted", "ph ph-minus-circle"], unconfirmed: ["unavailable", "Status unavailable", "ph ph-clock"],
    }[current];
    status.dataset.state = visual[0];
    state.textContent = visual[1] + (stale && current !== "unconfirmed" ? " · Last confirmed" : "");
    mark.className = `ac-mark ${visual[2]}`;
    title.textContent = `Subagent · ${child.title}`;
    const identity = child.actualRunner ?? child.selectedRunner;
    provider.dataset.provider = identity?.provider ?? "";
    model.textContent = identity ? `${providerLabel(identity.provider)} · ${identity.model ?? "Model unavailable"}` +
      (child.actualRunner?.reported ? "" : child.actualRunner ? " · Requested" : " · Selected") +
      (child.actualRunner && (stale || child.staleEvidence?.includes("attempts")) ? " · Last confirmed" : "") : "No model selected";
    const next = JSON.stringify([child, stale]);
    if (next === signature) return;
    signature = next;
    const transcript = child.messages.map(message => el("div", "ws-subagent-message",
      meta(message.tool ? `Tool · ${message.tool}` :
        ({ system: "Instructions", user: "Prompt", assistant: "Response", tool: "Tool result" })[message.role]),
      message.content ? el("p", "", message.content) : null,
      message.tools?.length ? el("p", "", `Called: ${message.tools.join(", ")}`) : null));
    const decision = child.selection;
    const candidate = decision?.candidate;
    const evidenceNotices = jobEvidenceNotices(child);
    const attemptsStale = stale || child.staleEvidence?.includes("attempts");
    const filesStale = stale || child.staleEvidence?.includes("files");
    body.replaceChildren(...[
      stale ? section("Evidence unavailable", el("p", "", "Subagent records unavailable. Showing last confirmed records.")) : null,
      section("Assigned task", el("p", "", child.task),
        meta([`Started ${clock.format(new Date(child.startedAt))}`,
          durationLabel(child.startedAt, child.finishedAt)].filter(Boolean).join(" · "))),
      decision ? section("Model selection", el("p", "", decision.reason),
        candidate ? el("p", "", `${providerLabel(candidate.provider)} · ${candidate.model}\n` +
          `${candidate.priceBasis}: USD ${candidate.priceNanosPerToken.input / 1000} input / ${candidate.priceNanosPerToken.output / 1000} output per million tokens.\n` +
          `Remaining approved allowance at selection: USD ${candidate.remainingAllowanceNanos / 1_000_000_000}.\n` +
          `Request ceiling: USD ${candidate.requestCeilingNanos / 1_000_000_000}.`) : null,
        ...decision.excludedProviders.map(option => el("p", "", `${providerLabel(option.provider)} · ${option.reason}`))) : null,
      section("Messages", ...transcript),
      child.attempts.length ? section(attemptsStale ? "Provider activity · Last confirmed" : "Provider activity", ...child.attempts.map(attempt => el("p", "",
        [clock.format(new Date(attempt.startedAt)), providerLabel(attempt.provider), attempt.reportedModel || attempt.requestedModel, attempt.status,
          attemptsStale && attempt.status === "pending" ? "Outcome unconfirmed" : null, attempt.failureReason].filter(Boolean).join(" · ")))) : null,
      child.activity.length ? section("Workspace activity", ...child.activity.map(event => el("p", "",
        [clock.format(new Date(event.at)), event.label, event.detail, event.status, event.stale ? "Last confirmed" : null].filter(Boolean).join(" · ")))) : null,
      evidenceNotices.length ? section("Evidence unavailable", ...evidenceNotices.map(text => el("p", "", text))) :
        child.connectorEvidenceUnavailable?.length ? section("Evidence unavailable",
          el("p", "", child.connectorEvidenceUnavailable.join(" · "))) : null,
      child.files.length ? section(filesStale ? "Associated files · Last confirmed" : "Associated files", ...child.files.map(file => el("p", "",
        `${file.path} · ${file.operation}`))) : null,
      child.result ? section("Result", el("p", "", child.result)) : null,
      child.error ? section("Blocker", el("p", "", child.error)) : null,
    ].filter(Boolean));
  }
  return { card, update };
}

// TaskRowsPlan and TaskRows share the transcript's disclosure. Reconcile by
// observation identity so polling doesn't close a row or move keyboard focus.
function updateTaskRows(list, events, state, ownerResolved) {
  const current = ["running", "streaming"].includes(state)
    ? events.findLastIndex(event => event.observation && !event.stale) : -1;
  const previous = new Map([...list.children].map(row => [row.dataset.key, row]));
  const counts = new Map();
  events.forEach((event, index) => {
    const identity = JSON.stringify([event.at, event.evidenceCategory, event.label, event.subagentId]);
    const count = counts.get(identity) ?? 0;
    counts.set(identity, count + 1);
    const key = identity + count;
    const finish = event.boundary === "finish";
    const tone = event.stale ? "stale"
      : event.status === "Failed" || event.detail === "Request rejected" || (finish && state === "failed") ? "failed"
      : event.kind === "warning" || (finish && state === "needs_review") ? "waiting"
      : index === current ? "running"
      : event.kind === "result" || event.status === "Completed" || (finish && state === "succeeded" && !ownerResolved) ? "done"
      : "recorded";
    const status = [event.status, event.stale ? "Last confirmed" : null].filter(Boolean).join(" · ") ||
      ({ done: "Completed", failed: "Failed", running: "Running", waiting: finish ? "Review" : "Warning" }[tone] ?? "");
    let row = previous.get(key);
    if (!row) {
      const time = el("time");
      const date = event.at == null ? null : new Date(event.at);
      if (date && Number.isFinite(date.getTime())) {
        time.dateTime = date.toISOString();
        time.textContent = clock.format(date);
      } else time.textContent = "Time unknown";
      const mark = el("span", "task-mark");
      mark.setAttribute("aria-hidden", "true");
      const summary = el("summary", "task-line", mark, el("span", "task-title", event.label),
        el("span", "task-pill"), icon("next", "task-arrow"));
      const detail = el("div", "task-detail", el("span"), time);
      row = el("li", "task-row", el("details", "", summary, detail));
      row.dataset.key = key;
      row.style.animationDelay = Math.min(index, 4) * 80 + "ms";
    }
    previous.delete(key);
    if (row.dataset.tone !== tone) {
      row.dataset.tone = tone;
      const mark = row.querySelector(".task-mark");
      if (tone === "done" || tone === "failed") mark.replaceChildren(icon(tone === "done" ? "check" : "alert"));
      else mark.textContent = tone === "waiting" ? "!" : String(index + 1);
    } else if (tone === "recorded" || tone === "running" || tone === "stale") {
      row.querySelector(".task-mark").textContent = String(index + 1);
    }
    if (index === current) row.setAttribute("aria-current", "step");
    else row.removeAttribute("aria-current");
    const pill = row.querySelector(".task-pill");
    pill.textContent = status;
    pill.hidden = !status;
    row.querySelector(".task-detail span").textContent = event.detail ?? "";
    if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null);
  });
  for (const row of previous.values()) row.remove();
}

export function createRunActivity(runKey, { defaultOpen = false, conversation = false } = {}) {
  const dense = !conversation && document.body.classList.contains("ws-agents-workspace");
  const root = el("div", "ws-run-activity");
  const leading = icon("activity", "ws-run-icon");
  const runningMark = el("span", "ac-status", el("span", "ac-mark ac-spinner"));
  runningMark.dataset.state = "running";
  runningMark.hidden = true;
  runningMark.setAttribute("aria-hidden", "true");
  const title = el("span", "ws-run-label");
  const meta = el("span", "ws-run-meta");
  const dots = el("span", "ws-waiting-dots", el("i"), el("i"), el("i"));
  dots.setAttribute("aria-hidden", "true");
  dots.hidden = true;
  const chevron = icon("next", "ws-run-chevron");
  const toggle = el("summary", "ws-run-toggle", leading, runningMark, title, meta, dots, chevron);
  const plain = el("div", "ws-run-plain");
  const body = el("div", "ws-run-body");
  const summarySection = el("section", "ws-run-section", el("h3", "", "Thinking summary"), el("p"));
  const timeline = el("ol", "ws-run-timeline");
  const activitySection = el("section", "ws-run-section", el("h3", "", "Activity"), timeline);
  const attemptsSection = el("section", "ws-run-section ws-run-attempts");
  attemptsSection.hidden = true;
  const flatEvents = el("div", "ws-run-flat-events");
  flatEvents.hidden = true;
  const output = link("", "#", dense ? "ac-chip" : "button button-quiet");
  body.append(summarySection, activitySection, attemptsSection, output);
  const disclosure = el("details", "ws-run-disclosure", toggle, body);
  if (conversation) root.classList.add("chat-tasks");
  let manual = false;
  if (runKey) {
    const key = `archipelago.run-activity:${runKey}`;
    try {
      const saved = sessionStorage.getItem(key);
      manual = saved !== null;
      disclosure.open = manual ? saved === "open" : defaultOpen;
    }
    catch { disclosure.open = defaultOpen; }
    toggle.addEventListener("click", () => { manual = true; });
    if (conversation) timeline.addEventListener("click", event => {
      if (event.target.closest(".task-line")) {
        manual = true;
        try { sessionStorage.setItem(key, "open"); } catch {}
      }
    });
    disclosure.addEventListener("toggle", () => {
      if (conversation && !manual) return;
      try { sessionStorage.setItem(key, disclosure.open ? "open" : "closed"); } catch {}
    });
  }
  const children = el("div", "ws-subagent-cards");
  const childCards = new Map();
  root.append(flatEvents, plain, disclosure, children);
  let rendered;

  function update({ state, label, events = [], waiting: nextWaiting = false, publicSummary, outputLink,
    startedAt, finishedAt, lastObservedAt, attempts = [], staleEvidence = [], subagents = [], subagentsStale = false, ownerResolved = false }) {
    if (state === "unconfirmed") {
      events = events.filter(event => !event.observation).map(event =>
        event.evidenceCategory === "attempts" && /^Waiting for .*response$/.test(event.detail || "")
          ? { ...event, detail: "Request outcome unconfirmed" } : event);
    }
    root.dataset.state = state;
    root.dataset.waiting = String(nextWaiting);
    for (const child of subagents) {
      let view = childCards.get(child.id);
      if (!view) {
        view = createSubagentCard(runKey, child.id);
        childCards.set(child.id, view);
        children.append(view.card);
      }
      view.update(child, state, subagentsStale);
    }
    const visibleChildren = new Set(subagents.map(child => child.id));
    for (const [id, view] of childCards) {
      if (!visibleChildren.has(id)) { view.card.remove(); childCards.delete(id); }
    }
    const duration = durationLabel(startedAt, finishedAt ?? lastObservedAt);
    const expandedContent = events.length > 0 || Boolean(publicSummary || outputLink || attempts.length);
    const focused = document.activeElement === toggle;
    disclosure.hidden = !expandedContent;
    plain.hidden = expandedContent;
    const container = expandedContent ? toggle : plain;
    if (title.parentElement !== container) container.prepend(leading, runningMark, title, meta, dots);
    const running = ["running", "streaming"].includes(state) && !nextWaiting && label !== "Current activity unavailable";
    runningMark.hidden = !running;
    leading.toggleAttribute("hidden", running);
    leading.firstElementChild.setAttribute("href", `/workspace-icons.svg#${states[state] ?? "activity"}`);
    title.textContent = dense && duration && !ownerResolved ? `${state === "succeeded" ? "Worked for" : state === "unconfirmed" ? "Last observed work" : label + " ·"} ${duration}` : label;
    title.title = label;
    meta.textContent = events.length ? `${events.length} ${events.length === 1 ? "event" : "events"}` : "";
    meta.hidden = !events.length;
    if (focused && !expandedContent) {
      plain.tabIndex = -1;
      plain.focus({ preventScroll: true });
    }
    dots.hidden = !nextWaiting;
    summarySection.hidden = !publicSummary;
    summarySection.lastElementChild.textContent = publicSummary ?? "";
    activitySection.hidden = !events.length;
    if (!outputLink && document.activeElement === output) toggle.focus({ preventScroll: true });
    output.hidden = !outputLink;
    if (outputLink) {
      output.textContent = outputLink.label;
      output.href = outputLink.href;
    }
    if (conversation) {
      activitySection.classList.toggle("cloud-plan", events.length > 1);
      if (!manual && !body.contains(document.activeElement)) {
        disclosure.open = events.length > 0 && (running || state === "needs_review" || state === "failed");
      }
      if (duration && events.length) meta.textContent += " · " + duration;
    }
    const signature = JSON.stringify([events, attempts, staleEvidence, state, ownerResolved]);
    if (signature === rendered) return;
    rendered = signature;
    if (conversation) updateTaskRows(timeline, events, state, ownerResolved);
    else timeline.replaceChildren(...events.map(event => {
      const timestamp = event.at == null ? null : new Date(event.at);
      const time = el("time", "", timestamp && Number.isFinite(timestamp.getTime()) ? clock.format(timestamp) : "Time unknown");
      if (timestamp && Number.isFinite(timestamp.getTime())) time.dateTime = timestamp.toISOString();
      const completed = !event.stale && (event.kind === "result" || event.status === "Completed" ||
        event.boundary === "finish" && state === "succeeded" && !ownerResolved);
      return el("li", completed ? "ws-run-completed" : "", time, icon(completed ? "check" : eventIcons[event.kind] ?? "activity", "ws-run-event-icon"),
        el("div", "ws-run-event-text", el("span", "", event.label), event.detail ? el("p", "", event.detail) : null),
        event.status || event.stale ? el("span", "ws-run-event-state", [event.status, event.stale ? "Last confirmed" : null].filter(Boolean).join(" · ")) : null);
    }));
    if (dense) {
      flatEvents.hidden = !events.length;
      flatEvents.replaceChildren(...events.map(event => el("div", "ws-run-flat-event",
        icon(eventIcons[event.kind] ?? "activity"), el("span", "", event.label),
        event.detail ? el("small", "", event.detail) : null,
        event.status || event.stale ? el("small", "", [event.status, event.stale ? "Last confirmed" : null].filter(Boolean).join(" · ")) : null,
        outputLink && event.boundary === "finish" ? link("Job record", outputLink.href, "ac-chip") : null)));
    }
    if (dense || conversation) {
      attemptsSection.hidden = !attempts.length;
      attemptsSection.replaceChildren(...attempts.map(attempt => el("div", "ws-run-flat-event",
        runnerMark(attempt.runner ?? attempt.provider), el("span", "", providerLabel(attempt.runner ?? attempt.provider)),
        el("small", "", [attempt.reportedModel || attempt.recordedModel || attempt.requestedModel,
          attempt.effort, attempt.status, staleEvidence.includes("attempts") ? "Last confirmed" : null].filter(Boolean).join(" · ")))));
    }
  }
  return { element: root, update };
}
