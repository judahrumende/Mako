import { metricText } from "./workspace-dom.js";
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
    function control(name, command, style) {
      const button = action(name, () => update(item, command), style);
      button.dataset.command = command;
      return button;
    }
    review.dataset.notice = item.id;
    const states = [item.read ? "Read" : "Unread"];
    if (item.dismissed) states.push("Dismissed");
    if (item.resolved) states.push(item.decisionState === "declined" ? "Declined" : "Resolved");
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
      error.replaceChildren();
      if (next.unread) metricText(next.unread, count);
      else count.replaceChildren();
      bell.title = bell.dataset.label = `Notifications, ${next.unread} unread`;
      bell.setAttribute("aria-label", bell.title);
      if (JSON.stringify(history) === JSON.stringify(next)) return;
      const previous = new Set(history?.items.map(item => item.id));
      const discovered = [];
      const initial = !history;
      history = next;
      for (const item of history.items) {
        const id = `history:${item.id}`;
        if (item.kind !== "decision" && item.kind !== "critical") {
          if (!initial && !previous.has(item.id) && !item.dismissed && !item.read && !item.resolved) discovered.push(item);
          continue;
        }
        // Funding has a single action in Inbox. Its bell entry updates in
        // place without another persistent prompt on each navigation.
        if (item.decisionState || item.dismissed || item.resolved) {
          if (visible.delete(id)) hideNotice(id);
        } else if (!visible.has(id) && !(location.pathname === "/inbox" && item.reviewUrl?.startsWith("/inbox/worker-proposals/") && ["all","proposals"].includes(new URLSearchParams(location.search).get("group") || "all"))) {
          visible.add(id);
          notify({ ...item, id, kind: "critical",
            onDismiss: () => update(item, "dismiss"), onReview: event => follow(event, item) });
          if (!initial && !previous.has(item.id)) discovered.push(item);
        }
      }
      void announce(discovered);
      render();
    } catch {
      if (current === revision) unavailable("Couldn’t load notifications.");
    }
  }

  input.addEventListener("input", render);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  window.addEventListener("online", refresh);
  setInterval(() => { if (!document.hidden) void refresh(); }, 2500);
  void refresh();
  return bell;
}
