import { el } from "./workspace-dom.js";
import { meta } from "./workspace-library.js";

const targetAmounts = [100_000, 3_000_000];
const labels = ["First 7 days", "First month"];
const perthDate = new Intl.DateTimeFormat("en-AU", {
  timeZone: "Australia/Perth", day: "numeric", month: "short", year: "numeric",
});
const perthTime = new Intl.DateTimeFormat("en-AU", {
  timeZone: "Australia/Perth", hour: "numeric", minute: "2-digit", hour12: true,
});

function aud(cents) {
  return "A$" + (cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function due(at) {
  return `Due ${perthDate.format(at)}, ${perthTime.format(at)} Perth`;
}

function row(label, target, deadline, status) {
  return el("section", "home-owner-milestone",
    el("div", "home-owner-milestone-title", el("strong", "", label), el("span", "", aud(target))),
    deadline === null ? null : meta(due(deadline)), meta(status));
}

export function renderOwnerEarnings(slot, evidence, now = Date.now()) {
  let content;
  if (!evidence) {
    content = [meta("Checking Owner payout records…")];
  } else if (evidence.unavailable) {
    content = [meta("We couldn't verify your receipts.")];
  } else if (!Number.isSafeInteger(evidence.launch) || evidence.launch === null) {
    content = [meta("Launch date unavailable.")];
  } else {
    const launch = evidence.launch;
    if (launch > now) {
      content = targetAmounts.map((target, index) => row(labels[index], target, null,
        "Not started · Waiting for launch"));
      if (content.length === slot.childNodes.length && content.every((node, index) => node.isEqualNode(slot.childNodes[index]))) return;
      slot.replaceChildren(...content);
      return;
    }
    const sourceMilestones = evidence.progress?.clock?.milestones;
    const deadlines = [sourceMilestones?.[0]?.deadline, sourceMilestones?.[1]?.deadline];
    const validDeadlines = deadlines.map(deadline => Number.isSafeInteger(deadline) && deadline > launch
      ? deadline : null);
    const available = evidence.progress?.available === true;
    const paid = evidence.progress?.clock?.paidCents;
    const validPaid = Number.isSafeInteger(paid) && paid >= 0;
    const checked = Number.isSafeInteger(evidence.now) ? ` · Checked ${perthTime.format(evidence.now)} Perth` : "";
    const received = available && validPaid
      ? meta(`${aud(paid)} verified in available bank records · complete total unavailable${checked}`) : null;
    content = [received, ...validDeadlines.map((deadline, index) => row(labels[index], targetAmounts[index], deadline,
      available ? "Complete payout coverage unavailable" : "Payout records unavailable"))].filter(Boolean);
  }
  if (content.length === slot.childNodes.length && content.every((node, index) => node.isEqualNode(slot.childNodes[index]))) return;
  slot.replaceChildren(...content);
}
