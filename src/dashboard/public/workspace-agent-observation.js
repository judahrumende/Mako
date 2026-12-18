import { agentPath, localTime } from "./workspace-ui.js";
import { card, status as evidenceStatus } from "./workspace-library.js";
import { metricText } from "./workspace-dom.js";
import { dispatchLabel } from "./workspace-agent-cards.js";
import { businessName, horizon } from "./coast.js";
import { profileUrl } from "./profile-navigation.js";

export function renderAgentObservation({
  observation, contextSnapshot, fleet, empty, key, link, route, identityAvatar, el, meta,
  agentLabel, selected, stale, detail, detailStale, title, jobHref, mark, stateOf,
  stateLabels, jobTime, jobRow, reviewRows, overview, isStale, refreshChildren,
}) {
  if (!observation) return;
  const snapshot = contextSnapshot();
  const data = snapshot?.data;
  const current = data?.available !== false ? data : null;
  const counts = Object.fromEntries((current?.groups ?? []).map(item => [item.name, item]));
  const chiefAgent = fleet.agents.find(agent => agent.id === "chief-of-staff");
  const workers = fleet.agents.filter(agent => agent.id !== "chief-of-staff");
  const member = (agent, role) => {
    const item = key(link("", route(agent.id), "agents-observation-member"), `member-${agent.id}`);
    item.append(identityAvatar(agent), el("span", "agents-bot-copy", el("strong", "", agent.name),
      meta(`${role} · ${agentLabel(agent)}`)));
    if (agent.id === selected.id) item.setAttribute("aria-current", "true");
    return item;
  };
  const scope = selected.taskSummary;
  const earnings = stale ? "Receipt status unconfirmed" : {
    earning: "Confirmed receipts recorded",
    "not-earning": "No confirmed receipts",
    unavailable: "Receipt status unavailable",
  }[selected.earnings] ?? "Receipt status unavailable";
  const number = value => Number.isFinite(value) ? value.toLocaleString() : "Unavailable";
  const charges = detail && !detailStale && detail.providers.every(provider => Number.isFinite(provider.costNanos))
    && !detail.unresolvedUsage ? new Intl.NumberFormat(undefined, {
      style: "currency", currency: "USD", currencyDisplay: "code", maximumFractionDigits: 6,
    }).format(detail.providers.reduce((sum, provider) => sum + provider.costNanos, 0) / 1e9) : "Unconfirmed";
  const metric = (label, value) => el("div", "agents-metric", el("dt", "", label),
    el("dd", "", metricText(value)));
  const currentRecords = [
    ...(counts.active?.jobs ?? []),
    ...(counts.planned?.jobs ?? []).filter(job => new Date(job.dueAt).getTime() <= Date.now()),
  ];
  const pending = failed => (current?.pendingMessages ?? []).filter(message => Boolean(message.dispatchError) === failed).map(message =>
    key(link(el("span", "", failed ? "Needs review · " : "Queued · ", title(message)), route(selected.id, { chat: message.conversationId }),
      "agents-task-row"), `message-${message.id}`));
  const rows = (records, fallback) => records.length ? el("div", "agents-observation-rows", ...records) : empty(fallback);
  const block = (label, content, action) => key(el("section", "agents-observation-card cloud-glass",
    el("div", "agents-observation-heading", el("h3", "", label), action), content), label);
  const lastConfirmed = snapshot?.error || isStale(selected) || selected.state === "unavailable";
  const unavailable = !current || current.available === false || snapshot?.error;
  const noRecords = unavailable ? "Activity records unavailable." : "No work recorded in this group.";
  const activity = job => {
    const state = stateOf(job, unavailable, current?.pauseReason);
    const phase = state === "running" || state === "waiting" ? job.activity : null;
    const row = key(link(el("span", "agents-bot-copy", el("strong", "", title(job)),
      meta([stateLabels[state], phase, jobTime(job)].filter(Boolean).join(" · "))), jobHref(job),
      "agents-task-row"), `job-${job.id}`);
    row.prepend(mark(state));
    return row;
  };
  const review = [...(counts.review?.jobs ?? []).map(job => jobRow(job)), ...pending(true), ...reviewRows(null, current)];
  const results = (counts.closed?.jobs ?? []).slice(0, 6).map(job =>
    key(link(el("span", "agents-bot-copy", el("strong", "", title(job)),
      meta(`${stateLabels[stateOf(job, snapshot?.error)]} · ${jobTime(job)}`)), jobHref(job),
      "agents-task-row"), `job-${job.id}`));
  const dispatcher = overview?.stale ? null : overview?.dispatcher?.agents.find(item => item.agentId === selected.id);
  refreshChildren(observation, [
    el("header", "agents-observation-header", el("h2", "", "Chief of Staff"), meta(businessName)),
    el("div", "agents-observation-team cloud-glass", chiefAgent ? el("div","coast-banner", horizon(),member(chiefAgent, "Chief of Staff")) : empty("No Chief of Staff recorded."),
      el("div", "agents-observation-workers", meta(chiefAgent ? "Workers" : "Agents"),
        ...(workers.length ? workers.map(agent => member(agent, chiefAgent ? "Worker" : "Agent")) : [empty("No Workers recorded.")]))),
    el("header", "agents-observation-header", link(el("div", "agents-observation-identity", identityAvatar(selected),
      el("div", "agents-bot-copy", el("h2", "", selected.name), meta(`${selected.id === "chief-of-staff" ? "Chief of Staff" : chiefAgent ? "Worker" : "Agent"} · ${agentLabel(selected)}`))), profileUrl(selected.id), "agents-profile-link"),
      link("Agent details", agentPath(selected.id), "ac-button")),
    lastConfirmed ? evidenceStatus(`Some information is unavailable.${snapshot?.data ? ` Last checked ${localTime(snapshot.data.checkedAt)}.` : ""}`, "waiting") : null,
    block("Business", el("div", "agents-observation-rows",
      el("p", "agents-observation-scope", scope ?? "Business scope unavailable."),
      meta(earnings),
      meta(dispatchLabel(dispatcher))), link("Money", `${agentPath(selected.id)}?tab=money`, "ws-link")),
    review.length ? key(card(el("h3", "", "Needs you"), rows(review, noRecords)), "Needs you") : null,
    block("Current activity", el("div", "agents-observation-rows",
      current?.pauseReason ? meta(current.pauseReason) : null,
      rows([...currentRecords.map(activity), ...pending(false)], unavailable ? "Current activity unavailable." : "No work running or due."),
      counts.active?.count > counts.active?.jobs.length ? link("Open active work records", `/jobs?agent=${encodeURIComponent(selected.id)}&group=active`) : null)),
    block("Performance", el("div", "agents-observation-rows",
      el("dl", "agents-metrics",
        metric("Recorded results", number(current?.results?.count)),
        metric("Closed jobs", number(counts.closed?.count)),
        metric("Provider calls this month", number(selected.state === "unavailable" ? null : selected.callsThisMonth)),
        metric("Tokens this month", number(selected.state === "unavailable" ? null : selected.monthTokens)),
        metric("Model charges this month", !detail || detailStale ? "Unavailable" : charges)),
      current?.historicalPartial ? meta("Some historical completion times were not recorded.") : null,
      detail?.unresolvedUsage > 0 ? meta("Some model charges remain unconfirmed.") : null)),
    block("Recent outcomes", rows(results, unavailable ? "Result history unavailable." : "No completed or failed jobs recorded."),
      counts.closed?.count > results.length ? link("More records", `${agentPath(selected.id)}?tab=jobs`, "ws-link") : null),
  ].filter(Boolean));
}
