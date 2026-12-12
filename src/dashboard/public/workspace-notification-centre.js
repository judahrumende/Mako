import { action, dialog, iconButton, meta, row, stack, toggle } from "./workspace-library.js";
import { hideNotice, notify } from "./workspace-notices.js";
import { el, get, link, localTime } from "./workspace-ui.js";

const endpoint = "/api/notifications";
const headings = {
  decision: "Decisions", critical: "Critical alerts", payment: "Payments",
  milestone: "Milestones", customer: "New customers",
};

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

export function notificationBell() {
  const sounds = notificationSounds();
  const bell = iconButton("bell", "Notifications", open);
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
  const error = el("div");
  error.setAttribute("role", "status");
  const visible = new Set();
  let history;
  let revision = 0;

  function open() {
    input.value = "";
    const modal = dialog("Notifications", input, sounds.control, error, list);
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
    review.dataset.notice = item.id;
    const states = [item.read ? "Read" : "Unread"];
    if (item.dismissed) states.push("Dismissed");
    if (item.resolved) states.push("Resolved");
    else if (item.kind === "decision") states.push("Pending");
    return el("article", "", stack(review, meta(`${localTime(item.occurredAt)} · ${states.join(" · ")}`),
      row(item.read ? null : action("Mark as read", () => update(item, "read")),
        item.dismissed || item.resolved ? null : action("Dismiss", () => update(item, "dismiss"), "quiet"))));
  }

  function render() {
    if (!list.isConnected || !history) return;
    const focused = document.activeElement.closest("article")?.querySelector("a")?.dataset.notice;
    const query = input.value.trim().toLocaleLowerCase();
    const groups = [];
    for (const [kind, title] of Object.entries(headings)) {
      const matches = history.items.filter(item => item.kind === kind &&
        `${title} ${item.message}`.toLocaleLowerCase().includes(query));
      if (matches.length) groups.push(el("section", "", el("h3", "", title), ...matches.map(entry)));
    }
    list.replaceChildren(...(groups.length ? groups : [meta(history.items.length
      ? "No matching notifications." : "No notifications yet.")]));
    if (focused) list.querySelector(`[data-notice="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  async function refresh() {
    const current = ++revision;
    try {
      const next = await get(endpoint);
      if (current !== revision) return;
      error.replaceChildren();
      count.textContent = next.unread ? String(next.unread) : "";
      bell.title = bell.dataset.label = `Notifications, ${next.unread} unread`;
      bell.setAttribute("aria-label", bell.title);
      if (JSON.stringify(history) === JSON.stringify(next)) return;
      const previous = new Set(history?.items.map(item => item.id));
      const announced = new Set();
      const initial = !history;
      history = next;
      for (const item of history.items) {
        const id = `history:${item.id}`;
        if (item.kind !== "decision" && item.kind !== "critical") {
          if (initial || previous.has(item.id) || item.dismissed || item.read || item.resolved ||
              announced.has(item.kind) || Date.now() - item.occurredAt > 60000) continue;
          announced.add(item.kind);
          notify({ ...item, id, onDismiss: () => update(item, "dismiss"), onReview: event => follow(event, item) });
          sounds.play(item.kind);
          continue;
        }
        if (item.dismissed || item.resolved) {
          if (visible.delete(id)) hideNotice(id);
        } else if (!visible.has(id)) {
          visible.add(id);
          notify({ ...item, id, kind: "critical",
            onDismiss: () => update(item, "dismiss"), onReview: event => follow(event, item) });
          if (!initial && !previous.has(item.id) && !announced.has(item.kind)) {
            announced.add(item.kind);
            sounds.play(item.kind);
          }
        }
      }
      render();
    } catch {
      if (current === revision) unavailable("Couldn’t load notifications.");
    }
  }

  input.addEventListener("input", render);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  window.addEventListener("online", refresh);
  setInterval(() => { if (!document.hidden) void refresh(); }, 15000);
  void refresh();
  return bell;
}
