import { action, dialog, iconButton, meta, row, stack, toggle } from "./workspace-library.js";
import { hideNotice, notify } from "./workspace-notices.js";
import { el, get, link, localTime } from "./workspace-ui.js";

const endpoint = "/api/notifications";
const briefEndpoint = "/api/notifications/brief";
const quietKey = "archipelago.notificationQuietHours";
const deferredKey = "archipelago.deferredNotices";
const headings = {
  decision: "Decisions", critical: "Critical alerts", payment: "Payments",
  milestone: "Milestones", customer: "New customers",
};

function readQuietHours() {
  try {
    const value = JSON.parse(localStorage.getItem(quietKey) ?? "{}");
    return {
      start: typeof value.start === "string" ? value.start : "",
      end: typeof value.end === "string" ? value.end : "",
    };
  } catch { return { start: "", end: "" }; }
}

function validTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function isQuietNow({ start, end }, now = new Date()) {
  if (!validTime(start) || !validTime(end) || start === end) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const from = minutes(start), until = minutes(end);
  return from < until ? current >= from && current < until : current >= from || current < until;
}

function readDeferred() {
  try {
    const value = JSON.parse(localStorage.getItem(deferredKey) ?? "[]");
    return Array.isArray(value) ? value.filter(id => typeof id === "string") : [];
  } catch { return []; }
}

function notificationSounds() {
  const key = "archipelago.notificationSounds";
  const cues = { payment: [660, 880], milestone: [880, 1320], decision: [520, 390] };
  let enabled = false;
  let audio;
  try { enabled = localStorage.getItem(key) === "on"; } catch {}

  function unlock() {
    if (!enabled || !window.AudioContext) return;
    try {
      audio ??= new AudioContext();
      if (audio.state === "suspended") void audio.resume().catch(() => {});
    } catch {}
  }
  document.addEventListener("click", unlock);
  document.addEventListener("keydown", unlock);

  const control = toggle("Notification sounds", enabled, checked => {
    enabled = checked;
    try { localStorage.setItem(key, enabled ? "on" : "off"); } catch {}
    unlock();
  }, "switch");

  function play(kind) {
    if (!enabled || !cues[kind] || audio?.state !== "running") return;
    const [from, to] = cues[kind];
    const start = audio.currentTime + (kind === "milestone" ? 0.2 : 0);
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.frequency.value = from;
    tone.frequency.exponentialRampToValueAtTime(to, start + 0.12);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.055, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.24);
    tone.connect(gain).connect(audio.destination);
    tone.start(start);
    tone.stop(start + 0.25);
  }
  return { control, play };
}

async function claimNotices(items) {
  if (!items.length) return [];
  const key = "archipelago.announcedNotices";
  function claim() {
    const seen = new Set(JSON.parse(localStorage.getItem(key) ?? "[]"));
    const fresh = items.filter(item => !seen.has(item.id));
    for (const item of fresh) seen.add(item.id);
    if (fresh.length) localStorage.setItem(key, JSON.stringify([...seen]));
    return fresh;
  }
  try {
    return navigator.locks ? await navigator.locks.request(key, claim) : claim();
  } catch {
    return items;
  }
}

export function notificationBell() {
  const sounds = notificationSounds();
  let quietHours = readQuietHours();
  const bell = iconButton("bell-ringing", "Notifications", open);
  bell.className = "ws-icon-control ws-bell";
  bell.setAttribute("aria-haspopup", "dialog");
  const count = el("span", "ws-bell-count");
  bell.append(count);
  const input = el("input", "ar-input");
  input.type = "search";
  input.placeholder = "Search notifications";
  input.setAttribute("aria-label", input.placeholder);
  input.autofocus = true;
  const list = el("div", "ws-notification-list");
  const briefing = el("section", "ws-daily-brief");
  const period = el("select");
  period.setAttribute("aria-label", "Briefing period");
  for (const [value, label] of [["day", "Today"], ["week", "7 days"], ["month", "30 days"]]) {
    const option = el("option", "", label);
    option.value = value;
    period.append(option);
  }
  const quietStart = el("input");
  quietStart.type = "time";
  quietStart.setAttribute("aria-label", "Quiet hours start");
  quietStart.value = quietHours.start;
  const quietEnd = el("input");
  quietEnd.type = "time";
  quietEnd.setAttribute("aria-label", "Quiet hours end");
  quietEnd.value = quietHours.end;
  const quietControl = el("div", "ws-notification-quiet",
    el("strong", "", "Quiet hours"),
    el("label", "", "From ", quietStart),
    el("label", "", "Until ", quietEnd),
    meta("Local browser time. In-app notices remain available."));
  const error = el("div");
  error.setAttribute("role", "status");
  const visible = new Set();
  let history;
  let revision = 0;

  function open() {
    input.value = "";
    const modal = dialog("Notifications", input, sounds.control, quietControl, period, briefing, error, list);
    modal.addEventListener("close", () => bell.focus({ preventScroll: true }));
    input.focus();
    render();
    void refresh();
  }

  function unavailable(message) {
    error.replaceChildren(row(meta(message), action("Retry", () => {
      input.focus();
      void refresh();
    })));
    count.textContent = "!";
    bell.title = bell.dataset.label = "Notifications, status unavailable";
    bell.setAttribute("aria-label", bell.title);
  }

  function saveQuietHours() {
    quietHours = { start: quietStart.value, end: quietEnd.value };
    try { localStorage.setItem(quietKey, JSON.stringify(quietHours)); } catch {}
  }

  function renderBrief(value) {
    const money = cents => new Intl.NumberFormat("en-AU", {
      style: "currency", currency: "AUD", currencyDisplay: "code",
    }).format(cents / 100);
    if (!value) {
      briefing.replaceChildren(meta("Daily briefing unavailable."));
      return;
    }
    const count = (label, amount) => el("div", "", `${label} · ${amount}`);
    const rows = [
      count("Confirmed receipts", `${money(value.receipts.amountCents)} · ${value.receipts.count}`),
      count("Recorded costs", `${money(value.costs.amountCents)} · ${value.costs.count}`),
      count("New leads · replies", `${value.leads.count} · ${value.replies.count}`),
      count("Delivery messages sent", value.deliveriesSent.count),
      count("Pending owner decisions", value.commitments.pendingDecisions),
    ];
    for (const problem of value.problems) {
      const item = el("div", "ws-brief-problem",
        `${problem.label} · ${problem.count} in period · `,
        link("Review latest", problem.href));
      rows.push(item);
    }
    const priority = link(value.priority.label, value.priority.href, "ws-brief-priority");
    const periodLabel = { day: "Today", week: "Last 7 days", month: "Last 30 days" }[value.period.id];
    const firstDate = new Date(value.period.start).toISOString().slice(0, 10);
    const lastDate = new Date(value.period.end - 1).toISOString().slice(0, 10);
    const state = value.unavailable.length
      ? meta(`Some records unavailable: ${value.unavailable.join(", ")}.`)
      : meta(rows.every(row => row.textContent?.endsWith("· 0") || row.textContent?.endsWith("· 0 · 0"))
        ? "Nothing recorded in this period." : `Updated ${localTime(value.checkedAt)}.`);
    briefing.replaceChildren(
      el("h3", "", `${periodLabel} · UTC`),
      meta(`${firstDate} to ${lastDate}`),
      state,
      ...rows,
      priority,
    );
  }

  function showCritical(item) {
    const id = `history:${item.id}`;
    if (visible.has(id)) return;
    visible.add(id);
    notify({ ...item, id, kind: "critical",
      onDismiss: () => update(item, "dismiss"), onReview: event => follow(event, item) });
  }

  async function update(item, action, navigate = false) {
    try {
      await get(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: item.id }), keepalive: true,
      });
      if (!navigate) await refresh();
    } catch {
      unavailable("Couldn’t save notification status.");
    }
  }

  function follow(event, item) {
    const navigate = !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    if (navigate) event.preventDefault();
    void update(item, "read", navigate).then(() => {
      if (navigate) location.assign(item.reviewUrl);
    });
  }

  function entry(item) {
    const review = link(item.message, item.reviewUrl);
    review.addEventListener("click", event => follow(event, item));
    function control(name, command, style) {
      const button = action(name, () => update(item, command), style);
      button.dataset.command = command;
      return button;
    }
    review.dataset.notice = item.id;
    const states = [item.read ? "Read" : "Unread"];
    if (item.dismissed) states.push("Dismissed");
    if (item.resolved) states.push("Resolved");
    else if (item.kind === "decision") states.push("Pending");
    return el("article", "", stack(review, meta(`${localTime(item.occurredAt)} · ${states.join(" · ")}`),
      row(item.read ? null : control("Mark as read", "read"),
        item.dismissed || item.resolved ? null : control("Dismiss", "dismiss", "quiet"))));
  }

  function render() {
    if (!list.isConnected || !history) return;
    const active = document.activeElement;
    const focused = list.contains(active) && active.closest("article")?.querySelector("a")?.dataset.notice;
    const query = input.value.trim().toLocaleLowerCase();
    const groups = [];
    for (const [kind, title] of Object.entries(headings)) {
      const matches = history.items.filter(item => item.kind === kind &&
        `${title} ${item.message}`.toLocaleLowerCase().includes(query));
      if (matches.length) groups.push(el("section", "", el("h3", "", title), ...matches.map(entry)));
    }
    list.replaceChildren(...(groups.length ? groups : [meta(history.items.length
      ? "No matching notifications." : "No notifications yet.")]));
    if (focused) {
      const review = list.querySelector(`[data-notice="${CSS.escape(focused)}"]`);
      const control = review?.closest("article").querySelector(`[data-command="${active.dataset.command}"]`);
      (control ?? review ?? input).focus({ preventScroll: true });
    }
  }

  async function announce(items) {
    const fresh = await claimNotices(items);
    const payments = fresh.filter(item => item.payment);
    if (payments.length > 1) {
      const amountCents = payments.reduce((sum, item) => sum + item.payment.amountCents, 0);
      const label = `${payments.length} payments confirmed`;
      notify({ id: `payments:${payments[0].id}`, kind: "payment", message: label, payment: { amountCents, label },
        reviewUrl: "/finance?tab=invoices" });
    }
    for (const item of fresh) {
      if (item.kind === "critical" || item.kind === "decision" || (item.payment && payments.length > 1)) continue;
      notify({ ...item, id: `history:${item.id}`, onDismiss: () => update(item, "dismiss"), onReview: event => follow(event, item) });
    }
    for (const kind of new Set(fresh.map(item => item.kind))) sounds.play(kind);
  }

  async function refresh() {
    const current = ++revision;
    try {
      const next = await get(endpoint);
      if (current !== revision) return;
      try {
        const brief = await get(`${briefEndpoint}?period=${encodeURIComponent(period.value || "day")}`);
        if (current !== revision) return;
        renderBrief(brief);
      } catch {
        if (current !== revision) return;
        renderBrief(null);
      }
      error.replaceChildren();
      count.textContent = next.unread ? String(next.unread) : "";
      bell.title = bell.dataset.label = `Notifications, ${next.unread} unread`;
      bell.setAttribute("aria-label", bell.title);
      const previous = new Set(history?.items.map(item => item.id));
      const discovered = [];
      const initial = !history;
      const quiet = isQuietNow(quietHours);
      history = next;
      for (const item of history.items) {
        const id = `history:${item.id}`;
        if (item.kind !== "decision" && item.kind !== "critical") {
          if (!initial && !previous.has(item.id) && !item.dismissed && !item.read && !item.resolved) discovered.push(item);
          continue;
        }
        if (item.dismissed || item.resolved) {
          if (visible.delete(id)) hideNotice(id);
        } else if (!visible.has(id)) {
          if (quiet) {
            if (!initial && !previous.has(item.id)) discovered.push(item);
            continue;
          }
          showCritical(item);
          if (!initial && !previous.has(item.id)) discovered.push(item);
        }
      }
      const active = history.items.filter(item => !item.read && !item.dismissed && !item.resolved);
      const activeById = new Map(active.map(item => [item.id, item]));
      const deferred = readDeferred().filter(id => activeById.has(id));
      if (quiet) {
        try { localStorage.setItem(deferredKey, JSON.stringify([...new Set([...deferred, ...active.map(item => item.id)])])); } catch {}
      } else {
        const candidates = [...new Set([...deferred, ...discovered.map(item => item.id)])]
          .map(id => activeById.get(id)).filter(Boolean);
        for (const item of candidates) if (item.kind === "critical" || item.kind === "decision") showCritical(item);
        if (candidates.length) await announce(candidates);
        try { localStorage.setItem(deferredKey, "[]"); } catch {}
      }
      render();
    } catch {
      if (current === revision) unavailable("Couldn’t load notifications.");
    }
  }

  input.addEventListener("input", render);
  period.addEventListener("change", () => void refresh());
  quietStart.addEventListener("change", saveQuietHours);
  quietEnd.addEventListener("change", saveQuietHours);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  window.addEventListener("online", refresh);
  setInterval(() => { if (!document.hidden) void refresh(); }, 15000);
  void refresh();
  return bell;
}
