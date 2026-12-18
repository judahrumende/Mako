import { action, meta } from "./workspace-library.js";
import { el, get, workspaceIcon } from "./workspace-ui.js";

export function screenPath(agentId, jobId) {
  return "/agents?" + new URLSearchParams({ bot: agentId, run: jobId, screen: "open" });
}

export function mountAgentScreen({ agentId, name, job, identity, top, reveal }) {
  const endpoint = "/api/agent-screen/" + encodeURIComponent(agentId);
  const client = crypto.randomUUID();
  const title = name + "’s screen";
  const triggerText = el("span", "", "Checking browser");
  const trigger = action("", () => { reveal(); expand(); }, "quiet");
  trigger.classList.add("screen-trigger");
  trigger.setAttribute("aria-label", title);
  trigger.append(workspaceIcon("screen", "screen-glyph"), triggerText);
  top.append(trigger);

  const frame = el("canvas", "screen-image");
  frame.width = 960; frame.height = 720;
  frame.setAttribute("role", "img");
  frame.setAttribute("aria-label", "Current browser tab");
  const ctx = frame.getContext("2d");
  const message = el("span", "screen-message", "Connecting…");
  const surface = el("div", "screen-surface", frame, message);
  const pill = el("span", "screen-open", workspaceIcon("screen-open", "screen-glyph"), "Open");
  const preview = el("button", "screen-preview", surface, pill);
  preview.type = "button";
  preview.setAttribute("aria-label", "Open " + title);
  preview.addEventListener("click", expand);
  const caption = meta(title);
  const recording = el("span", "screen-recording");
  const card = el("div", "screen-card", preview, el("div", "screen-caption", caption, recording));
  card.hidden = true;
  identity.after(card);
  const titleLabel = el("strong", "", name);
  const take = action("Take control", () => send("takeover"), "secondary");
  const hand = action("Hand back", () => send("handback"), "secondary");
  const teach = action("Teach a task", () => send(view.teaching ? "teach-end" : "teach-start"), "secondary");
  const collapse = action("", () => dialog.close(), "quiet");
  collapse.append(workspaceIcon("screen-collapse", "screen-glyph"));
  collapse.setAttribute("aria-label", "Collapse");
  const controls = el("header", "screen-controls", titleLabel, take, teach, hand, collapse);
  const panel = el("div", "screen-stage");
  const detail = el("div", "screen-detail");
  const alert = el("div", "screen-error");
  alert.setAttribute("role", "status");
  const actions = el("ol", "screen-events");
  const history = el("details", "screen-history", el("summary", "", "Activity"), actions);
  const snapshots = el("div", "screen-snapshots");
  const saveFrame = action("Save screenshot", () => send("save-screenshot"), "quiet");
  saveFrame.title = "Keep up to ten screenshots for this agent on this Mac.";
  const erase = action("Delete screenshots", async () => {
    try {
      await get(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client, action: "delete-screenshots" }) });
      await refreshHistory();
    } catch { alert.textContent = "Unable to delete screenshots."; }
  }, "quiet");
  erase.hidden = true;
  const workflow = el("section", "screen-workflow");
  workflow.hidden = true;
  const verification = el("section", "screen-workflow");
  verification.hidden = true;
  verification.setAttribute("role", "status");
  const registration = el("section", "screen-workflow");
  registration.hidden = true;
  const dialog = el("dialog", "screen-dialog", controls, verification, registration, panel, detail, alert, workflow,
    el("div", "screen-storage", saveFrame, erase), snapshots, history);

  async function refreshHistory() {
    try {
      const data = await get(endpoint + "?history=1" + (job ? "&job=" + encodeURIComponent(job) : ""));
      if (!dialog.open) return;
      erase.hidden = !data.screenshots.length;
      snapshots.replaceChildren(...data.screenshots.map(item => {
        const image = el("img");
        image.alt = "Saved " + new Date(item.at).toLocaleString();
        image.src = endpoint + "?capture=" + encodeURIComponent(item.id);
        const link = el("a", "", image);
        link.href = image.src;
        link.target = "_blank";
        link.rel = "noopener";
        return link;
      }));
      actions.replaceChildren(...data.actions.map(item => el("li", "",
        new Date(item.at).toLocaleString() + " · " + item.action + " · " + item.outcome)));
      history.hidden = !data.actions.length;
    } catch { alert.textContent = "History unavailable."; }
  }
  history.addEventListener("toggle", () => { if (history.open) void refreshHistory(); });

  let reviewedId;
  function review(proposal) {
    if (reviewedId === proposal.id && !workflow.hidden) return;
    reviewedId = proposal.id;
    const save = action("Save workflow", () => send("save-guide"), "secondary");
    save.disabled = !proposal.steps.length;
    workflow.replaceChildren(el("strong", "", "Review workflow for " + proposal.site),
      el("ol", "", ...proposal.steps.map(step => el("li", "", step))),
      meta("Saving replaces this agent’s guide for this site. Typed values are excluded."),
      save, action("Discard", () => send("teach-discard"), "quiet"));
    workflow.hidden = false;
    save.focus();
  }
  dialog.setAttribute("aria-label", title);
  document.body.append(dialog);

  let view, scheduled, lastFrame, lastShown, currentJob, busy = false, owns = false, revision = 0;
  let pending = Promise.resolve();
  let openRequested = new URLSearchParams(location.search).get("screen") === "open";
  const key = value => value?.jobId + "/" + value?.generation;
  const scope = () => ({ jobId: view.jobId, generation: view.generation, client, teachingId: view.teachingId });
  function expand() {
    if (dialog.open) return;
    panel.append(surface);
    dialog.showModal();
    void refreshHistory();
    collapse.focus({ preventScroll: true });
    void refresh();
  }
  dialog.addEventListener("close", () => {
    preview.prepend(surface);
    if (preview.getClientRects().length) preview.focus({ preventScroll: true });
    else trigger.focus({ preventScroll: true });
  });
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  });

  function clear(text) {
    lastFrame = null;
    ctx.clearRect(0, 0, frame.width, frame.height);
    frame.hidden = true;
    message.hidden = false;
    message.textContent = text;
  }

  function render(next) {
    if (currentJob !== next.jobId) {
      owns = false;
      workflow.hidden = true;
      workflow.replaceChildren();
      currentJob = next.jobId;
      if (dialog.open) dialog.close();
    }
    view = next;
    if (view.control !== "owner") owns = false;
    if (!owns && !workflow.hidden) {
      workflow.hidden = true;
      workflow.replaceChildren();
    }
    if (owns && next.proposal) review(next.proposal);
    const available = ["live", "paused"].includes(view.status);
    const state = view.external ? "Browser viewer unavailable for a separate process" : view.status === "queued" ? "Waiting for browser capacity" :
      view.status === "loading" ? "Loading…" : view.status === "blocked" ? "Browser blocked" : view.sensitive ? "Private step" : view.control === "waiting" ? "Waiting for handback" :
      view.control === "owner" ? (owns ? "You’re in control" : "Owner in control") :
      ({ idle: "Browser idle", blocked: "Browser blocked", loading: "Loading…", live: "Live", unavailable: "Unavailable" })[view.status] || "Paused";
    if (lastFrame !== key(view) || view.sensitive || !["live","paused"].includes(view.status)) clear(state);
    if (next.registration && next.registration.id !== registration.dataset.request) {
      const request = next.registration;
      registration.dataset.request = request.id;
      const decide = approve => send("registration", { ...request, approve });
      registration.replaceChildren(el("strong", "", "Review free account registration"),
        el("p", "", request.url), meta("Expected confirmation: " + request.receipt),
        action("Approve registration", () => decide(true)), action("Decline registration", () => decide(false), "quiet"));
    }
    registration.hidden = !next.registration || !!view.verification;
    verification.hidden = !view.verification;
    if (verification.dataset.kind !== (view.verification || "")) {
      verification.dataset.kind = view.verification || "";
      verification.textContent = view.verification === "authentication"
        ? "Check your trusted device for a sign-in request. Codes stay private. The agent will recheck this page without resubmitting."
        : view.verification ? "This site needs a human check. Take control to review it, then hand back. If unavailable, the agent will defer this step." : "";
    }
    triggerText.textContent = view.verification ? "Verification needed" : next.registration ? "Review registration" : state;
    trigger.title = title + " · " + state;
    card.hidden = !view.jobId;
    if (openRequested) {
      openRequested = false;
      reveal();
      expand();
    }
    saveFrame.hidden = !!view.verification || !available || !view.jobId || view.sensitive;
    if (!view.jobId) {
      take.hidden = hand.hidden = teach.hidden = true;
      detail.textContent = "No active browser tab.";
      return;
    }
    if (lastShown !== view.jobId) {
      lastShown = view.jobId;
      if (matchMedia("(min-width: 1200px)").matches && !dialog.open) reveal();
    }
    take.hidden = view.sensitive || !available || view.control === "owner";
    hand.hidden = teach.hidden = !owns;
    hand.disabled = view.teaching || !workflow.hidden;
    teach.disabled = !!view.verification || !workflow.hidden || (view.sensitive && !view.teaching);
    teach.textContent = view.teaching ? "End recording" : "Teach a task";
    const seconds = Math.max(0, Math.floor((Date.now() - view.teachingSince) / 1000));
    recording.hidden = !view.teaching;
    recording.textContent = view.teaching ? "● REC " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") : "";
    (dialog.open ? titleLabel : caption).after(recording);
    const activeTab = view.tabs?.findIndex(tab => tab.active);
    const tab = activeTab >= 0 && view.tabs.length > 1 ? "Tab " + (activeTab + 1) + " of " + view.tabs.length : null;
    detail.textContent = [state, tab, view.site].filter(Boolean).join(" · ");
    frame.tabIndex = owns ? 0 : -1;

  }

  function send(action, input) {
    if (!view?.jobId) return;
    const body = action === "registration" ? { ...scope(), action, ...input } : { ...scope(), action, input };
    pending = pending.then(async () => {
      if (key(body) !== key(view)) return;
      busy = true;
      revision++;
      try {
        const next = await get(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (action === "takeover") owns = true;
        if (action !== "heartbeat") alert.textContent = "";
        if (action === "save-screenshot") await refreshHistory();
        if (next.proposal) review(next.proposal);
        if (action === "save-guide" || action === "teach-discard") {
          workflow.hidden = true;
          workflow.replaceChildren();
          alert.textContent = action === "save-guide" ? "Workflow saved." : "Workflow discarded.";
        }
        render(next);
        if (action === "takeover") frame.focus();
      } catch (error) {
        if (action === "heartbeat") { owns = false; hand.hidden = teach.hidden = true; }
        alert.textContent = error.message;
      } finally { busy = false; }
    });
    return pending;
  }
  function acceptsInput() { return dialog.open && owns && lastFrame === key(view) && !view.sensitive; }
  frame.addEventListener("click", event => {
    if (!acceptsInput()) return;
    frame.focus();
    const r = frame.getBoundingClientRect();
    send("input", { type: "click", x: (event.clientX - r.left) * 960 / r.width, y: (event.clientY - r.top) * 720 / r.height });
  });
  frame.addEventListener("wheel", event => {
    if (!acceptsInput()) return;
    event.preventDefault();
    send("input", { type: "scroll", deltaX: event.deltaX, deltaY: event.deltaY });
  }, { passive: false });
  frame.addEventListener("keydown", event => {
    if (!acceptsInput() || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    if (event.key.length === 1) send("input", { type: "text", text: event.key });
    else if (/^(Enter|Backspace|ArrowLeft|ArrowRight|ArrowUp|ArrowDown)$/.test(event.key)) send("input", { type: "key", key: event.key });
    else return;
    event.preventDefault();
  });

  let polling = false, suspended = false, readController;
  async function refresh() {
    if (polling || suspended || document.hidden || !trigger.isConnected) return;
    polling = true;
    const controller = new AbortController();
    readController = controller;
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      if (document.hidden || busy) return;
      const read = revision;
      const next = await get(endpoint + (job ? "?job=" + encodeURIComponent(job) : ""),
        { mode: "same-origin", signal: controller.signal });
      if (busy || read !== revision) return;
      render(next);
      if (!view.jobId || !surface.getClientRects().length || view.sensitive || !["live","paused"].includes(view.status)) return;
      const id = key(next);
      const result = await fetch(endpoint + "?" + new URLSearchParams({ job: next.jobId, frame: next.generation }),
        { cache: "no-store", mode: "same-origin", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4500)]) });
      if (!result.ok) throw Error("Frame unavailable");
      const bitmap = await createImageBitmap(await result.blob());
      try {
        if (key(view) !== id || view.sensitive || busy || document.hidden || read !== revision) return;
        ctx.drawImage(bitmap, 0, 0, frame.width, frame.height);
        if (next.pointer) {
          ctx.beginPath(); ctx.arc(next.pointer.x, next.pointer.y, 6, 0, 2 * Math.PI);
          ctx.fillStyle = "#136ef4"; ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke();
        }
        frame.hidden = false;
        message.hidden = true;
        lastFrame = id;
      } finally { bitmap.close(); }
    } catch (error) {
      if (suspended || document.hidden) return;
      clear("Screen unavailable");
      take.hidden = saveFrame.hidden = hand.hidden = teach.hidden = registration.hidden = true;
      if (error.status === 404) {
        owns = false;
        card.hidden = true;
        view = undefined;
      }
      triggerText.textContent = error.status === 404 ? "No active tab" : "Browser unavailable";
      detail.textContent = triggerText.textContent;
    } finally {
      clearTimeout(timeout);
      readController = undefined;
      polling = false;
      clearTimeout(scheduled);
      if (!suspended && !document.hidden && trigger.isConnected) scheduled = setTimeout(refresh, controller.signal.aborted ? 0 : dialog.open ? 320 : view?.jobId ? 1250 : 3500);
    }
  }
  setInterval(() => { if (owns && !document.hidden) send("heartbeat"); }, 4000);
  function disconnect() {
    if (!owns || !view?.jobId) return;
    owns = false;
    navigator.sendBeacon(endpoint, new Blob([JSON.stringify({ ...scope(), action: "disconnect" })], { type: "application/json" }));
  }
  window.addEventListener("pagehide", () => {
    suspended = true;
    revision++;
    clearTimeout(scheduled);
    readController?.abort();
    disconnect();
  });
  window.addEventListener("pageshow", () => {
    if (!suspended) return;
    suspended = false;
    void refresh();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { revision++; clearTimeout(scheduled); readController?.abort(); clear("Paused preview"); disconnect(); }
    else void refresh();
  });
  clear("Connecting…");
  void refresh();
}
