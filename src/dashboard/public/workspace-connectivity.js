import { card, label, meta } from "./workspace-library.js";
import { get } from "./workspace-ui.js";

export function connectivityNotice(changed = () => {}) {
  const title = label("");
  const detail = meta("");
  const notice = card(title, detail);
  notice.setAttribute("role", "status");
  notice.tabIndex = -1;
  notice.hidden = true;
  let recovering = false;
  let revision = 0;
  let cleared;

  function render(data) {
    changed(data.state);
    if (data.state === "online" && (recovering || data.review?.pendingCheckouts ||
      data.review?.unavailableAgents?.length || notice.contains(document.activeElement))) {
      const review = data.review;
      cleared = ["Connectivity pause cleared.", [
        review?.paused ? "The fleet was paused when the connection returned." : "Only eligible work can continue.",
        review?.pendingJobs || review?.pendingMail || review?.pendingTools ? "Check unconfirmed actions before retrying." : "",
        review?.pendingCheckouts ? "Check unconfirmed payment links in Finance before issuing another invoice." : "",
        review?.unavailableAgents?.length ? `Couldn’t read ${review.unavailableAgents.join(", ")}. Check the agent records in Agents and repair local access.` : "",
        review?.usdUnverified ? "Verify costs in Sales and Finance before spending USD." : "",
      ].filter(Boolean).join(" ")];
    }
    recovering = data.state === "offline" || data.state === "awaiting";
    const message = {
      offline: ["Offline", "Online work is paused. Permitted local checks can continue. Eligible work resumes automatically after reconnection."],
      awaiting: ["Back online", "Checking permissions, funds and pending actions before automatic recovery."],
      inactive: ["Online work paused", "Recovery runs on the active host. Restored copies cannot take ownership here."],
      unavailable: ["Connection status unavailable", "Checking again before resuming online work."],
      online: cleared,
    }[data.state];
    if (data.state !== "online") cleared = undefined;
    notice.hidden = !message;
    if (!message) return;
    if (title.textContent !== message[0]) title.textContent = message[0];
    if (detail.textContent !== message[1]) detail.textContent = message[1];
  }

  async function refresh() {
    if (document.hidden) return;
    const read = ++revision;
    const data = await get("/api/connectivity").catch(() => ({ state: "unavailable" }));
    if (read === revision) render(data);
  }

  void refresh();
  setInterval(refresh, 3000);
  document.addEventListener("visibilitychange", refresh);
  return notice;
}
