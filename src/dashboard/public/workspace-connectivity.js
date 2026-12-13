import { action, card, grow, label, meta, row } from "./workspace-library.js";
import { get } from "./workspace-ui.js";

export function connectivityNotice(changed = () => {}) {
  const title = label("");
  const detail = meta("");
  const control = action("Continue", resume, "primary");
  const notice = card(row(grow(title), control), detail);
  notice.setAttribute("role", "status");
  notice.tabIndex = -1;
  notice.hidden = true;
  let outage;
  let pending = false;
  let revision = 0;
  let cleared;

  function render(data) {
    changed(data.state);
    if (data.state === "online" && (outage || data.review?.pendingCheckouts ||
      data.review?.unavailableAgents?.length || notice.contains(document.activeElement))) {
      const review = data.review;
      cleared = ["Connectivity pause cleared.", [
        review?.paused ? "The fleet was paused at Continue." : "Only eligible work can continue.",
        review?.pendingJobs || review?.pendingMail || review?.pendingTools ? "Check unconfirmed actions before retrying." : "",
        review?.pendingCheckouts ? "Check unconfirmed payment links in Finance before issuing another invoice." : "",
        review?.unavailableAgents?.length ? `Continue couldn’t read ${review.unavailableAgents.join(", ")}. Check the agent records in Agents and repair local access.` : "",
        review?.usdUnverified ? "Verify costs in Sales and Finance before spending USD." : "",
      ].filter(Boolean).join(" ")];
    }
    outage = data.state === "awaiting" ? data.outage : undefined;
    const message = {
      offline: ["Offline", "Online work is paused. Permitted local checks can continue. Reconnect to see Continue."],
      awaiting: ["Back online", "Continue eligible work after checking permissions, funds and pending actions. Other pauses stay in place."],
      inactive: ["Online work paused", "Use Continue on the active dashboard. Restored copies cannot take ownership here."],
      unavailable: ["Connection status unavailable", "Checking again before enabling Continue."],
      online: cleared,
    }[data.state];
    if (data.state !== "online") cleared = undefined;
    if (!outage && document.activeElement === control) notice.focus({ preventScroll: true });
    control.hidden = !outage;
    notice.hidden = !message;
    if (!message) return;
    if (title.textContent !== message[0]) title.textContent = message[0];
    if (detail.textContent !== message[1]) detail.textContent = message[1];
  }

  async function refresh() {
    if (pending || document.hidden) return;
    const read = ++revision;
    const data = await get("/api/connectivity").catch(() => ({ state: "unavailable" }));
    if (read === revision) render(data);
  }

  async function resume() {
    if (pending || !outage) return;
    pending = true;
    ++revision;
    control.setAttribute("aria-disabled", "true");
    detail.textContent = "Checking permissions, funds and pending actions…";
    try {
      const result = await get("/api/connectivity", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ outage }) });
      render(result);
    } catch {
      render({ state: "unavailable" });
      detail.textContent = "Couldn’t confirm Continue. Checking the saved state again.";
    } finally {
      pending = false;
      control.removeAttribute("aria-disabled");
    }
  }

  void refresh();
  setInterval(refresh, 3000);
  document.addEventListener("visibilitychange", refresh);
  return notice;
}
