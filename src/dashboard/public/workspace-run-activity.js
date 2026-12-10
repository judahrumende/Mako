import { el, link, workspaceIcon as icon } from "./workspace-ui.js";

const states = {
  queued: "activity", running: "activity", streaming: "compose", succeeded: "check",
  failed: "alert", needs_review: "alert", unconfirmed: "alert",
};
const eventIcons = { file: "document", search: "search", writing: "compose", result: "check", warning: "alert" };
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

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

export function createRunActivity(runKey) {
  const dense = document.body.classList.contains("ws-agents-workspace");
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
  if (runKey) {
    const key = `archipelago.run-activity:${runKey}`;
    try { disclosure.open = sessionStorage.getItem(key) === "open"; } catch {}
    disclosure.addEventListener("toggle", () => {
      try {
        if (disclosure.open) sessionStorage.setItem(key, "open");
        else sessionStorage.removeItem(key);
      } catch {}
    });
  }
  root.append(flatEvents, plain, disclosure);
  let rendered;
  let waitTimer;
  let waiting = false;

  function update({ state, label, events = [], waiting: nextWaiting = false, publicSummary, outputLink,
    startedAt, finishedAt, lastObservedAt, attempts = [] }) {
    root.dataset.state = state;
    root.dataset.waiting = String(nextWaiting);
    const duration = durationLabel(startedAt, finishedAt ?? lastObservedAt);
    const expandedContent = events.length > 0 || Boolean(publicSummary || outputLink || attempts.length);
    const focused = document.activeElement === toggle;
    disclosure.hidden = !expandedContent;
    plain.hidden = expandedContent;
    const container = expandedContent ? toggle : plain;
    if (title.parentElement !== container) container.prepend(leading, runningMark, title, meta, dots);
    const running = ["running", "streaming"].includes(state) && !nextWaiting;
    runningMark.hidden = !running;
    leading.hidden = running;
    leading.firstElementChild.setAttribute("href", `/workspace-icons.svg#${states[state] ?? "activity"}`);
    title.textContent = dense && duration ? `${state === "succeeded" ? "Worked for" : state === "unconfirmed" ? "Last observed work" : label + " ·"} ${duration}` : label;
    title.title = label;
    meta.textContent = events.length ? `${events.length} ${events.length === 1 ? "event" : "events"}` : "";
    meta.hidden = !events.length;
    if (focused && !expandedContent) {
      plain.tabIndex = -1;
      plain.focus({ preventScroll: true });
    }
    if (waiting !== nextWaiting) {
      waiting = nextWaiting;
      clearTimeout(waitTimer);
      dots.hidden = true;
      if (waiting) waitTimer = setTimeout(() => { dots.hidden = false; }, 180);
    }
    summarySection.hidden = !publicSummary;
    summarySection.lastElementChild.textContent = publicSummary ?? "";
    activitySection.hidden = !events.length;
    if (!outputLink && document.activeElement === output) toggle.focus({ preventScroll: true });
    output.hidden = !outputLink;
    if (outputLink) {
      output.textContent = outputLink.label;
      output.href = outputLink.href;
    }
    const signature = JSON.stringify([events, attempts]);
    if (signature === rendered) return;
    rendered = signature;
    timeline.replaceChildren(...events.map(event => {
      const timestamp = event.at == null ? null : new Date(event.at);
      const time = el("time", "", timestamp && Number.isFinite(timestamp.getTime()) ? clock.format(timestamp) : "Time unknown");
      if (timestamp && Number.isFinite(timestamp.getTime())) time.dateTime = timestamp.toISOString();
      return el("li", "", time, icon(eventIcons[event.kind] ?? "activity", "ws-run-event-icon"),
        el("div", "ws-run-event-text", el("span", "", event.label), event.detail ? el("p", "", event.detail) : null),
        event.status ? el("span", "ws-run-event-state", event.status) : null);
    }));
    if (dense) {
      flatEvents.hidden = !events.length;
      flatEvents.replaceChildren(...events.map(event => el("div", "ws-run-flat-event",
        icon(eventIcons[event.kind] ?? "activity"), el("span", "", event.label),
        event.detail ? el("small", "", event.detail) : null,
        event.status ? el("small", "", event.status) : null,
        outputLink && event.boundary === "finish" ? link("Job record", outputLink.href, "ac-chip") : null)));
      attemptsSection.hidden = !attempts.length;
      attemptsSection.replaceChildren(...attempts.map(attempt => el("div", "ws-run-flat-event",
        runnerMark(attempt.runner ?? attempt.provider), el("span", "", providerLabel(attempt.runner ?? attempt.provider)),
        el("small", "", [attempt.reportedModel || attempt.recordedModel || attempt.requestedModel,
          attempt.effort, attempt.status].filter(Boolean).join(" · ")))));
    }
  }
  return { element: root, update };
}
