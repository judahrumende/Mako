import { button, el, jobPath, link, workspaceIcon as glyph } from "./workspace-ui.js";
import { confirmedRunning, dispatchLabel } from "./workspace-activity.js";

const $ = id => document.getElementById(`chief-${id}`);
const rendered = new WeakMap();
const presets = ["initials", "ink", "sage", "rose", "violet"];
const states = {
  queued: "Queued",
  running: "Running",
  succeeded: "Completed",
  failed: "Couldn’t finish",
  needs_review: "Needs your attention",
};
export function text(id, value) {
  const node = $(id);
  if (node.textContent !== value) node.textContent = value;
}

export function error(id, message = "") {
  text(id, message);
  $(id).hidden = !message;
}

export function time(value) {
  const date = new Date(value);
  return value == null || Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function avatar(node, name, selection) {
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

export function update(node, value, build) {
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

export function focusKey(node, key) {
  node.dataset.chiefFocus = key;
  return node;
}

export function empty(message) {
  return el("p", "chief-meta chief-empty", message);
}

export function label(state) {
  return states[state] ?? "Status unavailable";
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

export function createChiefPanels({ openDialog, chatUrl }) {
  let overview, overviewError, chatId, status;
  function activeLabel(job) {
    if (job.ownerResolved) return "Resolved by owner";
    if (job.state === "queued" && new Date(job.dueAt).getTime() > Date.now()) return "Scheduled";
    if (job.state === "running" && (overviewError || !confirmedRunning(job))) return "Execution unconfirmed";
    return label(job.state);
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
    const { lastObservedAt: _, checkedAt, ...visible } = job;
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

  function render(snapshot) {
    ({ overview, overviewError, chatId, status } = snapshot);
    const sources = uniqueSources(overview?.sources ?? []);
    const attention = overview?.attention ?? [];
    update($("attention"), [attention, overview?.summary?.review, overviewError, overview?.partial], () => attention.length ? [
      focusKey(button(overviewError || overview?.partial ? "Review last recorded decisions ›" : `${overview?.summary?.review || attention.length} to review ›`, event => openDialog("activity", event.currentTarget), "chief-control chief-card-review"), "review-decisions"),
    ] : []);
    update($("sources"), [sources, overview?.searchStatus, overviewError, overview?.searchUnavailable, Boolean(overview?.profile)], () => sourceDisclosure(sources, overview?.searchStatus));
    renderTeamUpdate();
    renderPresence();
    renderOutputs();
    renderActivity();
    renderSources(sources);
  }
  return { render };
}

export function createChiefProfile({ getProfile, saveProfile, changed, closed }) {
  let profileAvatar = "initials";
  let avatarRead = 0;
  function openProfile() {
    const profile = getProfile();
    if (!profile) return;
    $("profile-name").value = profile.name;
    $("profile-description").value = profile.description || "";
    $("profile-preference").value = profile.preference || "";
    $("avatar-file").value = "";
    profileAvatar = profile.avatar || "initials";
    error("profile-error");
    renderProfileAvatar();
    if (!$("profile-dialog").open) $("profile-dialog").showModal();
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
    closed();
  });
  $("profile-form").addEventListener("submit", async event => {
    event.preventDefault();
    const name = $("profile-name").value.trim();
    if (!name || $("profile-save").disabled) return;
    $("profile-save").disabled = true;
    error("profile-error");
    try {
      await saveProfile({
        name, avatar: profileAvatar, description: $("profile-description").value.trim(), preference: $("profile-preference").value.trim(),
      });
      $("profile-dialog").close();
      await changed();
    } catch (failure) {
      error("profile-error", failure.message || "Couldn’t save the profile.");
    } finally {
      $("profile-save").disabled = false;
    }
  });
  $("profile-open").addEventListener("click", openProfile);
  $("card-edit").addEventListener("click", openProfile);
  return { open: openProfile };
}
