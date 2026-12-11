import { agentPath, agentSetupEmpty, agentStatus, aud, badge, button, el, get, heading, jobEvidenceNotices, jobPath, jobStatus, jobTime, link, localTime, ownerResolutionLabel, recordedTime, primary, proposalPath, quiet, readPendingRun, retainJobEvidence, row, rowList, section, setCurrent, warning } from "./workspace-ui.js";
import { copyJob, downloadJob, renderJobDraft } from "./job-export.js";
import { createRunActivity, providerLabel } from "./workspace-run-activity.js";

const root = document.getElementById("workspace-view");
const [, page = "", agentId, jobId] = location.pathname.split("/");
const params = new URLSearchParams(location.search);
const walkthroughPath = "/jobs/walkthrough";
const newJob = () => link("New job", "/jobs/new", primary);
const titleFor = label => { document.title = `${label} · Archipelago`; };

function show(...nodes) {
  root.replaceChildren(...nodes.filter(Boolean));
  root.setAttribute("aria-busy", "false");
}

function nav(label, items, current) {
  const result = el("nav", "ws-tabs", ...items.map(([id, text, path]) => {
    const item = link(text, path);
    return id === current ? setCurrent(item) : item;
  }));
  result.setAttribute("aria-label", label);
  return result;
}

function attentionRows(agents, pending, proposals = [], decision = false) {
  const rows = agents.filter(agent => agent.attentionCount > 0 || agent.state === "unavailable").map(agent =>
    row({ title: agent.name, subtitle: agent.usageReviewCount ? "Check model charges"
      : agent.needsReview ? "Review a job" : agent.state === "unavailable" ? "Agent status unavailable" : "Check agent setup",
      href: `${agentPath(agent.id)}?tab=${agent.usageReviewCount || agent.needsReview ? "jobs#reviews" : "settings"}`,
      end: badge("Review", "warn") }));
  rows.push(...pending.map(purchase => row({
    title: `Purchase from ${purchase.merchant}`,
    subtitle: decision ? el("span", "ws-decision-reason", aud(purchase.amountCents),
      purchase.reason ? el("span", "", purchase.reason) : null) : aud(purchase.amountCents),
    href: `/finance?tab=purchases&agent=${encodeURIComponent(purchase.agent)}`,
    end: badge(decision ? "Review purchase" : "Purchase", "warn"),
  })));
  rows.push(...proposals.map(proposal => row({
    title: `Suggested agent: ${proposal.name}`, subtitle: "Review the proposed role, limits and permissions before creation.",
    href: proposalPath(proposal.id), end: badge("Proposal"),
  })));
  return rows;
}

function salesRows(sales) {
  return (sales?.pending ?? []).map(item => row({
    title: item.organization, subtitle: item.reason, href: `/work?view=sales&lead=${encodeURIComponent(item.id)}`,
    end: badge("Sales", "warn"),
  }));
}

function jobTitle(prompt) {
  const line = prompt.trim().split(/\r?\n/u)[0].replace(/\s+/gu, " ");
  const sentence = /^.{8,72}?[.!?](?=\s|$)/u.exec(line)?.[0];
  if (sentence) return sentence;
  if (line.length <= 64) return line || "Agent job";
  const space = line.lastIndexOf(" ", 64);
  return line.slice(0, space > 35 ? space : 64) + "…";
}

function jobRow(job) {
  return row({
    title: jobTitle(job.title ?? job.prompt ?? ""), subtitle: [job.agentName, job.activity, jobTime(job)].filter(Boolean).join(" · "),
    href: jobTarget(job), end: jobStatus(job),
  });
}

const jobTarget = job => job.conversationId
  ? job.agentId === "chief-of-staff" ? `/chief?chat=${encodeURIComponent(job.conversationId)}`
    : `/agents?bot=${encodeURIComponent(job.agentId)}&chat=${encodeURIComponent(job.conversationId)}`
  : jobPath(job.agentId, job.id);

function updateRows(container, rows, empty) {
  if (!rows.length) {
    if (container.firstChild?.textContent !== empty || container.firstChild?.tagName !== "P")
      container.replaceChildren(rowList([], empty));
    return;
  }
  let list = container.querySelector(":scope > .ws-list");
  if (!list) {
    list = rowList(rows, empty);
    container.replaceChildren(list);
    return;
  }
  const existing = new Map([...list.children].map(item => [item.firstElementChild.href, item]));
  for (const [index, next] of rows.entries()) {
    const anchor = next.firstElementChild;
    const old = existing.get(anchor.href);
    existing.delete(anchor.href);
    if (old && old.innerHTML !== next.innerHTML) old.firstElementChild.replaceChildren(...anchor.childNodes);
    const item = old ?? next;
    if (list.children[index] !== item) list.insertBefore(item, list.children[index] ?? null);
  }
  for (const item of existing.values()) item.remove();
}

function monitor(check, interval = 10000) {
  let checking = false;
  let timer;
  async function refresh() {
    if (checking || document.hidden) return;
    clearTimeout(timer);
    checking = true;
    try { await check(); } finally {
      checking = false;
      if (!document.hidden) timer = setTimeout(refresh, interval);
    }
  }
  document.addEventListener("visibilitychange", () => {
    clearTimeout(timer);
    if (!document.hidden) void refresh();
  });
  void refresh();
}

let homeSignature;
let homeLastChecked;
async function home() {
  if (location.hash === "#agents") return location.replace("/agents");
  if (location.hash === "#revenue-goals") return location.replace("/finance?tab=goals");
  titleFor("Home");
  const results = await Promise.allSettled([
    get("/api/agents"), get("/api/jobs?group=active"), get("/api/jobs?group=finished"),
    get("/api/purchase-notifications"), get("/api/inbox/proposals"), get("/api/sales/attention"),
    get("/api/chief/overview"), get("/api/jobs?group=scheduled"),
  ]);
  if (results[0].status === "rejected") throw results[0].reason;
  const [fleet, active, finished, purchases, proposals, sales, overview, scheduled] = results.map(item => item.status === "fulfilled" ? item.value : null);
  const firstRun = fleet.agents.length === 0;
  const pendingRun = readPendingRun();
  const currentJobs = overview?.active ?? active?.jobs ?? [];
  const recent = overview?.recent ?? finished?.jobs ?? [];
  const upcoming = overview?.scheduled ?? scheduled?.jobs ?? [];
  const highlights = [...recent.filter(job => !job.conversationId), ...recent.filter(job => job.conversationId)];
  const signature = JSON.stringify([fleet, currentJobs, recent, upcoming, purchases, proposals, sales, pendingRun, overview?.attention, overview?.partial, overview?.next, overview?.summary, overview?.dispatcher?.state, results.map(item => item.status)]);
  homeLastChecked = Date.now();
  root.querySelector("[data-home-stale]")?.remove();
  const lastChecked = root.querySelector("[data-home-checked]");
  if (lastChecked) lastChecked.textContent = `Last checked ${localTime(homeLastChecked)}`;
  if (signature === homeSignature) return;
  homeSignature = signature;
  const focused = root.contains(document.activeElement) ? document.activeElement.href : null;
  const chief = fleet.agents.find(agent => agent.id === "chief-of-staff");
  const hasChiefJob = Boolean(chief?.lastJobState);
  const activeJob = currentJobs.find(job => job.state === "running") ?? currentJobs[0];
  const attention = [...attentionRows(fleet.agents, purchases?.pending ?? [], proposals?.proposals ?? []), ...salesRows(sales)];
  const links = new Set(attention.map(item => item.firstElementChild.href));
  for (const item of overview?.attention ?? []) {
    const href = new URL(item.href, location.origin);
    if (href.origin === location.origin && !links.has(href.href)) {
      attention.push(row({ title: jobTitle(item.title ?? ""), subtitle: item.action, href: href.pathname + href.search + href.hash, end: badge("Needs review", "warn") }));
      links.add(href.href);
    }
  }
  const availability = results.slice(1).some(item => item.status === "rejected") || overview?.partial || active?.partial.length || finished?.partial.length || scheduled?.partial.length;
  if (firstRun && !pendingRun && !attention.length && !active?.jobs.length && !finished?.jobs.length) {
    show(heading("Home"), availability ? warning("Some workspace activity is unavailable. Reload to check again.") : null, agentSetupEmpty());
    if (focused) root.querySelector(".ws-agent-empty a").focus({ preventScroll: true });
    return;
  }
  const requiresAction = attention.length > 0;
  const next = !fleet.agents.length
    ? ["Set up an agent", "Pick one job for your agent to do.", "/agents/new"]
    : activeJob ? ["View current work", "Follow the job and open its result when it’s ready.", jobTarget(activeJob)]
    : chief && !hasChiefJob && !recent.length ? chief.connectionCheckedAt
      ? ["Open Chief of Staff", "The connection is checked. Review its first job when you’re ready.", "/chief"]
      : ["Check the connection", "Check its connection and give it its first job.", `${agentPath(chief.id)}?tab=settings#providers`]
    : chief && sales?.growth?.hasObligations ? ["Review paid work", sales.growth.nextAction, "/finance?tab=growth"]
    : chief?.providerChain.includes("openai") && sales && !sales.configured ? ["Open sales", sales.growth?.configured ? sales.growth.nextAction : "Connect business tools and approve a bounded customer test.", "/work?view=sales"]
    : chief?.providerChain.includes("openai") && sales?.configured ? ["Review growth", sales.growth?.nextAction ?? "Review funded work and accepted deliveries.", "/finance?tab=growth"]
    : ["Run a job", "Give an agent a task and review the instructions before it starts.", "/jobs/new"];
  const action = pendingRun ? ["Check status", "A job was started in this tab. Check its status before starting another.", "/jobs/new"]
    : requiresAction
      ? ["Go to Inbox", "There’s a decision waiting for you.", "/inbox"] : next;
  const showCurrentJob = activeJob && action === next;
  const checked = el("p", "ws-meta", `Last checked ${localTime(homeLastChecked)}`);
  checked.dataset.homeChecked = "";
  const intro = el("section", "ws-primary ws-home-action",
    el("h2", "", showCurrentJob ? jobTitle(activeJob.title) : action[2] === "/inbox" ? "Needs you"
      : fleet.agents.length ? "Next step" : "Start with one agent"),
    showCurrentJob ? el("p", "", activeJob.agentName, " · ", jobStatus(activeJob), " · ", jobTime(activeJob)) : el("p", "", action[1]),
    el("div", "ws-actions", link(action[0], action[2], primary)));
  const sidebarContent = attention.length || availability
    ? section("Needs your attention",
      rowList(attention.slice(0, 3), availability ? "Some items couldn’t be checked." : "Nothing to review right now."),
      link("View inbox", "/inbox")) : null;
  show(heading("Home"),
    availability ? warning("Some workspace activity is unavailable. Reload to check again.") : null,
    el("div", showCurrentJob ? "ws-grid ws-home-current" : "ws-grid",
      intro,
      el("div", "ws-body ws-stack",
        overview?.summary?.complete ? el("p", "ws-meta", `${overview.summary.running} running · ${overview.summary.queued} queued · ${overview.summary.scheduled} scheduled · ${overview.summary.completed} completed in the last 7 UTC days`) : null,
        overview?.dispatcher?.reason ? el("p", "ws-meta", overview.dispatcher.reason) : null,
        section("Recent results", rowList(highlights.slice(0, 3).map(jobRow), availability ? "Results could not be fully checked." : "Results will appear after agents finish jobs."), link("Finished jobs", "/jobs?group=finished")),
        section("Now", rowList(currentJobs.filter(job => !showCurrentJob || job.id !== activeJob.id || job.agentId !== activeJob.agentId).slice(0, 3).map(jobRow), availability ? "Work status is incomplete." : showCurrentJob ? "No other jobs are running or due." : "No jobs running or due."), link("All jobs", "/jobs")),
        section("Next", overview?.next
          ? el("p", "ws-meta", `${overview.next.agentName ?? "Agent"} · ${recordedTime(overview.next.dueAt) ?? "Time unavailable"}`)
          : rowList([...upcoming].sort((a, b) => a.dueAt - b.dueAt).slice(0, 3).map(jobRow), availability ? "Schedule status is incomplete." : "No future jobs in the schedule list."), link("Scheduled jobs", "/jobs?group=scheduled")),
        checked),
      sidebarContent ? el("aside", "ws-aside ws-stack", sidebarContent) : null));
  if (focused) [...root.querySelectorAll("a")].find(item => item.href === focused)?.focus({ preventScroll: true });
}

async function agents() {
  titleFor("Agents");
  const { mountAgents } = await import("./workspace-agents.js");
  await mountAgents(root);
}

const jobGroups = [["all", "All"], ["active", "Running / queued"], ["scheduled", "Scheduled"], ["finished", "Finished"], ["review", "Needs review"]];

async function jobs() {
  titleFor("Jobs");
  const group = jobGroups.some(([value]) => value === params.get("group")) ? params.get("group") : "all";
  const fleet = await get("/api/agents").catch(() => null);
  const practice = link("Try a practice job", walkthroughPath, quiet);
  const launch = newJob();
  const select = el("select", "", new Option("All agents", ""), ...(fleet?.agents ?? []).map(agent => new Option(agent.name, agent.id)));
  const selected = params.get("agent") ?? "";
  select.value = selected;
  const request = new URLSearchParams({ group });
  if (selected) request.set("agent", selected);
  if (params.has("before")) request.set("before", params.get("before"));
  const title = params.get("title")?.trim() ?? "";
  if (title.length >= 2 && title.length <= 96) request.set("title", title);
  const target = (value, before, agent = selected, search = title) => {
    const query = new URLSearchParams();
    if (value !== "all") query.set("group", value);
    if (agent) query.set("agent", agent);
    if (before) query.set("before", before);
    if (search.length >= 2 && search.length <= 96) query.set("title", search);
    return query.size ? `/jobs?${query}` : "/jobs";
  };
  select.addEventListener("change", () => location.assign(target(group, null, select.value)));
  const search = el("input"); search.type = "search"; search.value = title; search.maxLength = 96; search.placeholder = "Job title";
  search.minLength = 2;
  const form = el("form", "ws-toolbar-form", el("label", "", "Search jobs", search),
    el("label", "", "Agent", select), el("button", quiet, "Search"));
  form.addEventListener("submit", event => { event.preventDefault(); location.assign(target(group, null, select.value, search.value.trim())); });
  const checked = el("p", "ws-meta", "Checking jobs…");
  const results = el("div", "ws-stack");
  const paging = el("div", "ws-actions");
  const filters = nav("Job status filters", jobGroups.map(([key, label]) => [key, label, target(key)]), group);
  const stages = [
    ["Needs review", job => job.state === "needs_review"],
    ["Running", job => job.state === "running" && job.fresh === true],
    ["Unconfirmed execution", job => job.state === "running" && job.fresh !== true],
    ["Queued", job => job.state === "queued" && job.dueAt <= Date.now()],
    ["Scheduled", job => job.state === "queued" && job.dueAt > Date.now()],
    ["Finished", job => ["succeeded", "failed"].includes(job.state)],
  ];
  const buckets = new Map(stages.map(([label]) => {
    const content = el("div");
    return [label, { content, section: section(label, content) }];
  }));
  for (const item of buckets.values()) { item.section.hidden = true; results.append(item.section); }
  const empty = el("p", "ws-empty", "No jobs in this view.");
  results.append(empty);
  empty.hidden = true;
  const setup = agentSetupEmpty();
  setup.hidden = true;
  show(heading("Jobs", "Follow work from its first instruction to its result.",
      el("div", "ws-heading-actions", practice, launch)),
    filters, form, checked, results, paging, setup);
  if (!fleet) select.disabled = true;
  let lastChecked;
  let nextPage;
  monitor(async () => {
    try {
      const data = await get(`/api/jobs?${request}`);
      lastChecked = Date.now();
      checked.textContent = `${data.partial?.length ? "Jobs for some agents unavailable · " : ""}${data.jobs.length} on this page · Last checked ${localTime(lastChecked)}`;
      setup.hidden = !(fleet?.agents.length === 0 && !data.jobs.length && !data.partial?.length);
      launch.hidden = !setup.hidden;
      filters.hidden = form.hidden = results.hidden = !setup.hidden;
      empty.hidden = !!data.jobs.length;
      empty.textContent = data.partial?.length ? "No jobs could be read in this view." : "No jobs in this view.";
      for (const [label, matches] of stages) {
        const bucket = buckets.get(label);
        const records = data.jobs.filter(matches);
        if (label === "Finished") records.sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
        if (label === "Scheduled") records.sort((a, b) => a.dueAt - b.dueAt);
        bucket.section.hidden = !records.length;
        updateRows(bucket.content, records.map(jobRow), "");
      }
      if (nextPage !== data.next) {
        nextPage = data.next;
        paging.replaceChildren(...[
          params.has("before") ? link("First page", target(group), quiet) : null,
          data.next ? link("More jobs", target(group, data.next), quiet) : null,
        ].filter(Boolean));
      }
    } catch {
      checked.textContent = `Job status unavailable.${lastChecked ? ` Last checked ${localTime(lastChecked)}.` : ""}`;
      empty.textContent = "Job status unavailable.";
      for (const status of results.querySelectorAll(".ws-status[data-tone=active]")) {
        status.dataset.tone = "warn";
        status.textContent = "Unconfirmed";
      }
    }
  });
}

const statusText = {
  succeeded: "Review the result before using it.",
  failed: "The job stopped. Check the recorded details before starting again.",
  needs_review: "This job needs an owner decision before work can continue.",
};

let jobRegions;

function runActivity(job, unconfirmed = false) {
  const partial = Boolean(job.partialOutput && !job.output);
  const state = unconfirmed || job.state === "running" && !job.fresh ? "unconfirmed"
    : job.state === "running" && partial && job.activity === "Writing response" ? "streaming" : job.state;
  const due = job.state === "queued" && job.dueAt > Date.now();
  const label = ownerResolutionLabel(job) ?? {
    queued: due ? "Scheduled" : "Waiting to start",
    running: job.activity || "Running",
    streaming: "Writing response",
    succeeded: "Completed",
    failed: "Failed",
    needs_review: "Needs review",
    unconfirmed: "Status unconfirmed",
  }[state];
  return {
    state, label, events: job.events ?? [],
    ownerResolved: job.ownerResolved, subagents: job.subagents, subagentsStale: job.staleEvidence?.includes("subagents"), staleEvidence: job.staleEvidence,
    startedAt: job.startedAt, finishedAt: job.finishedAt, lastObservedAt: job.lastObservedAt,
    waiting: !partial && (state === "queued" && !due || state === "running" && job.activity === "Waiting for response"),
  };
}

function jobView(job) {
  titleFor("Job details");
  const set = ["running", "queued"].includes(job.state);
  const due = job.dueAt > Date.now();
  const attempts = job.attempts ?? [];
  const message = job.ownerResolved ? "" : (job.state === "running" && job.fresh !== true ? "Current execution could not be confirmed."
    : job.state === "succeeded" && !job.output ? "No final result was committed."
    : statusText[job.state] ?? (job.state === "queued" && due ? `Scheduled for ${localTime(job.dueAt)}.` : ""));
  if (!jobRegions) {
    const header = heading(jobTitle(job.prompt), job.agentName);
    const activity = createRunActivity(`${job.agentId}/${job.id}`);
    const announcement = el("p", "visually-hidden");
    announcement.setAttribute("role", "status");
    const message = el("p", "ws-muted");
    const actions = el("div", "ws-actions");
    const checked = el("p", "ws-meta");
    const output = el("div", "workspace-preview job-draft");
    output.tabIndex = -1;
    const feedback = el("p", "ws-meta");
    feedback.setAttribute("role", "status");
    const sourceNotice = el("div", "ws-meta");
    const exports = el("div", "ws-actions",
      button("Copy result", async () => { feedback.textContent = await copyJob(lastJob.output); }),
      button("Download result", () => downloadJob(lastJob.output)));
    const result = section("Result", el("div", "", output, exports, feedback));
    const related = el("div", "ws-job-related");
    const instructions = el("pre", "ws-instructions", job.prompt);
    const detail = el("details", "ws-panel", el("summary", "", "Task instructions"), instructions);
    const errorMessage = el("p", "ws-instructions");
    const error = el("details", "ws-panel", el("summary", "", "Recorded job details"), errorMessage);
    const cost = el("p", "ws-muted");
    const requests = el("ol", "ws-timeline");
    const dates = el("ol", "ws-timeline");
    const costs = el("details", "ws-job-history", el("summary", "", "Model costs"), cost, requests);
    const statusPanel = el("section", "ws-primary ws-job-status", announcement, activity.element, result, sourceNotice, message, actions);
    const body = el("div", "ws-body ws-stack", detail, error, related);
    jobRegions = { activity, announcement, message, checked, actions, result, output, exports, feedback, sourceNotice,
      related, instructions, error, errorMessage, dates, requests, cost };
    show(link("Back to Jobs", "/jobs", "ws-breadcrumb"), header,
      el("div", "ws-grid ws-job-grid",
        statusPanel,
        body,
        el("aside", "ws-aside ws-stack-small", section("Run details", dates), checked, costs)));
  }
  const view = jobRegions;
  const finished = job.state === "succeeded";
  const activity = runActivity(job);
  view.activity.update(activity);
  if (view.announcement.textContent !== activity.label) view.announcement.textContent = activity.label;
  if (view.message.textContent !== message) view.message.textContent = message;
  view.message.hidden = !message;
  if (view.instructions.textContent !== job.prompt) view.instructions.textContent = job.prompt;
  view.error.hidden = !job.error;
  if (view.errorMessage.textContent !== (job.error ?? "")) view.errorMessage.textContent = job.error ?? "";
  if (job.error && ["failed", "needs_review"].includes(job.state) && lastJob?.state !== job.state) view.error.open = true;
  const finalOutput = finished && job.output;
  const partialOutput = !finalOutput && job.partialOutput;
  const text = finalOutput || partialOutput || "";
  view.result.querySelector("h2").textContent = partialOutput ? "Provisional response" : "Result";
  view.result.hidden = !text && set;
  view.exports.hidden = !finalOutput;
  const notices = jobEvidenceNotices(job);
  view.sourceNotice.hidden = !notices.length;
  const noticeSignature = JSON.stringify(notices);
  if (view.sourceNotice.dataset.signature !== noticeSignature) {
    view.sourceNotice.replaceChildren(...notices.map(text => el("p", "ws-meta", text)));
    view.sourceNotice.dataset.signature = noticeSignature;
  }
  const sourceSignature = JSON.stringify(job.sources);
  if (view.outputText !== text || view.outputIsFinal !== !!finalOutput || view.sourceSignature !== sourceSignature) {
    const focus = view.output.contains(document.activeElement) ? document.activeElement : null;
    if (text) renderJobDraft(view.output, text, job.sources);
    else view.output.replaceChildren(el("p", "ws-empty", "No result was recorded."));
    if (focus && focus !== view.output) {
      const replacement = Array.from(view.output.querySelectorAll("a")).find(anchor =>
        anchor.href === focus.href && anchor.textContent === focus.textContent);
      (replacement ?? view.output).focus({ preventScroll: true });
    }
    view.feedback.textContent = "";
    view.outputText = text;
    view.outputIsFinal = !!finalOutput;
    view.sourceSignature = sourceSignature;
  }
  const dates = [
    ["Scheduled due time", recordedTime(job.dueAt) ?? "Time unavailable"],
    ...(recordedTime(job.startedAt) ? [["Execution started", recordedTime(job.startedAt)]] : []),
    ...(recordedTime(job.lastEventAt) ? [["Last execution event", recordedTime(job.lastEventAt)]] : []),
    ...(["succeeded", "failed"].includes(job.state) ? [["Finished", recordedTime(job.finishedAt) ?? "Completion time unavailable"]] : []),
  ];
  const requests = attempts.map(attempt => [[providerLabel(attempt.provider), attempt.reportedModel ?? attempt.requestedModel ?? attempt.recordedModel].filter(Boolean).join(" · "), [
    recordedTime(attempt.startedAt) ?? "Time unavailable",
    attempt.status === "actual" ? "Usage reported" : attempt.status === "unresolved" ? "Charge unresolved"
      : attempt.status === "pending" ? "Pending" : "Rejected",
    attempt.reportedModel && attempt.requestedModel && attempt.reportedModel !== attempt.requestedModel ? `Requested ${attempt.requestedModel}` : null,
    attempt.fallbackReason, attempt.failureReason, job.staleEvidence?.includes("attempts") ? "Last confirmed" : null,
  ].filter(Boolean).join(" · ")]);
  const charges = attempts.filter(attempt => attempt.status !== "rejected");
  const reported = charges.every(attempt => attempt.status === "actual" && Number.isSafeInteger(attempt.costNanos));
  const cost = job.evidenceAvailability?.attempts === "unavailable" ? "Current provider usage unavailable."
    : charges.length === 0 ? "No provider usage recorded" : reported
    ? `${charges.some(attempt => attempt.provider === "openai") ? "Estimated up to " : ""}USD ${(charges.reduce((total, item) => total + item.costNanos, 0) / 1_000_000_000).toLocaleString(undefined, { maximumFractionDigits: 9 })}`
    : "One or more charges are unconfirmed";
  if (view.cost.textContent !== cost) view.cost.textContent = cost;
  for (const [key, rows] of [["dates", dates], ["requests", requests]]) {
    const signature = JSON.stringify(rows);
    if (view[key].dataset.signature !== signature) {
      view[key].replaceChildren(...rows.map(([label, value]) =>
        el("li", "", el("strong", "", label), el("span", "ws-meta", value))));
      view[key].dataset.signature = signature;
    }
  }
  if (!lastJob || lastJob.state !== job.state || lastJob.proposal !== job.proposal) {
    const next = job.proposal ? link("Review suggested agent", proposalPath(job.id), primary)
      : job.state === "needs_review" ? link("Review this job", `${agentPath(job.agentId)}?tab=jobs#reviews`, primary)
      : set ? button("Check status", refreshJob) : link("Open agent", agentPath(job.agentId), quiet);
    const heldFocus = view.actions.contains(document.activeElement) || view.related.contains(document.activeElement);
    view.actions.replaceChildren(...(finished && !job.proposal ? [] : [next]));
    view.related.replaceChildren(...(finished && !job.proposal ? [next] : []));
    if (heldFocus) next.focus({ preventScroll: true });
  }
}

let lastJob;
let jobSignature;
let jobLastChecked;
let checkTimer;
let jobRequest = false;
let failureCount = 0;
async function refreshJob() {
  if (jobRequest) return;
  clearTimeout(checkTimer);
  jobRequest = true;
  try {
    const job = retainJobEvidence(lastJob, await get(`/api${jobPath(agentId, jobId)}`));
    const { checkedAt, ...visible } = job;
    const observation = JSON.stringify([visible, job.state === "queued" && job.dueAt > Date.now()]);
    jobLastChecked = Date.now();
    if (observation !== jobSignature) jobView(job);
    jobRegions.checked.textContent = `Last checked ${localTime(jobLastChecked)}`;
    jobSignature = observation;
    lastJob = job;
    const stale = root.querySelector("[data-job-stale]");
    if (stale?.contains(document.activeElement)) {
      const target = jobRegions.activity.element.querySelector(".ws-run-disclosure:not([hidden]) summary, .ws-run-plain:not([hidden])");
      if (target.tagName !== "SUMMARY") target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
    stale?.remove();
    failureCount = 0;
  } catch (error) {
    failureCount++;
    jobSignature = undefined;
    if ([401, 403, 404].includes(error.status)) {
      jobRegions = lastJob = undefined;
      failureCount = 0;
      show(heading(error.status === 404 ? "Job not found" : "Job unavailable", "Check the link or return to Jobs."), link("Back to Jobs", "/jobs", quiet));
    } else {
      if (!lastJob) show(heading("Couldn’t check this job", "Archipelago couldn’t confirm its current status."));
      if (["running", "queued"].includes(lastJob?.state) && jobRegions) {
        jobRegions.activity.update(runActivity(lastJob, true));
        jobRegions.announcement.textContent = "Current execution could not be confirmed.";
      }
      if (!root.querySelector("[data-job-stale]")) {
        const notice = warning(lastJob ? `Couldn’t refresh. Last confirmed ${localTime(jobLastChecked)}.` : "Try checking again when the dashboard is available.");
        notice.dataset.jobStale = "";
        notice.append(" ", button("Check status", refreshJob));
        root.prepend(notice);
      }
    }
  } finally {
    jobRequest = false;
    const partial = jobEvidenceNotices(lastJob ?? {}).length > 0;
    if (!document.hidden && (failureCount > 0 || partial || ["running", "queued"].includes(lastJob?.state)))
      checkTimer = setTimeout(refreshJob, failureCount ? Math.min(30000, 5000 * 2 ** failureCount) : partial ? 10000 : 5000);
  }
}

async function inbox(retry) {
  titleFor("Inbox");
  const results = await Promise.allSettled([
    get("/api/agents"), get("/api/purchase-notifications"), get("/api/inbox/proposals"), get("/api/jobs?group=review"), get("/api/sales/attention"),
  ]);
  const [fleet, purchases, proposals, reviews, sales] = results.map(item => item.status === "fulfilled" ? item.value : null);
  const selectedFilter = params.get("group");
  const filters = [["all", "All"], ["jobs", "Jobs"], ["charges", "Charges"], ["proposals", "Agent proposals"], ["purchases", "Purchases"], ["sales", "Sales"]];
  const selected = filters.some(([key]) => key === selectedFilter) ? selectedFilter : "all";
  const contains = key => selected === "all" || selected === key;
  const input = (fleet?.agents ?? []);
  const checkAgents = contains("charges") ? input.filter(agent => agent.usageReviewCount > 0) : [];
  const otherAgents = selected === "all" ? input.filter(agent => !agent.usageReviewCount && !agent.needsReview
    && (agent.attentionCount || agent.state === "unavailable")) : [];
  const groups = [
    ["Model charges", attentionRows(checkAgents, [])],
    ["Jobs to review", contains("jobs") ? (reviews?.jobs ?? []).map(jobRow) : []],
    ["Purchase decisions", attentionRows([], contains("purchases") ? purchases?.pending ?? [] : [], [], true)],
    ["Sales decisions", contains("sales") ? salesRows(sales) : []],
    ["Agent proposals", attentionRows([], [], contains("proposals") ? proposals?.proposals ?? [] : [])],
    ["Agent setup", attentionRows(otherAgents, [])],
  ].filter(([, entries]) => entries.length);
  const sources = ["agent and charge status", "purchase requests", "agent proposals", "job reviews", "sales decisions"];
  const unavailable = sources.filter((_, index) => results[index].status === "rejected");
  if (reviews?.partial.length) unavailable.push("reviews for some agents");
  const outcome = unavailable.length ? warning(`Couldn’t check ${unavailable.join(", ")}. Available records are shown below.`) : null;
  if (outcome) {
    outcome.append(" ", button("Retry inbox", async event => {
      const control = event.currentTarget;
      if (control.getAttribute("aria-disabled") === "true") return;
      control.setAttribute("aria-disabled", "true");
      outcome.firstChild.textContent = "Checking the inbox… ";
      await inbox(control);
    }));
  }
  const empty = {
    all: "You’re caught up in this view.",
    jobs: "No jobs need review.",
    charges: "No model charges need review.",
    proposals: "No agent proposals to review.",
    purchases: "No purchase requests to review.",
    sales: "No sales decisions to review.",
  };
  const heldFocus = retry && document.activeElement === retry;
  if (fleet?.agents.length === 0 && !groups.length && !outcome) {
    show(heading("Inbox"), agentSetupEmpty());
    if (heldFocus) root.querySelector(".ws-agent-empty a").focus({ preventScroll: true });
    return;
  }
  const decisionList = entries => {
    const list = rowList(entries, outcome ? "No items available in this view." : empty[selected]);
    list.classList.add("ws-decision-list");
    return list;
  };
  show(heading("Inbox", "See what needs an owner decision and open the original record."),
    nav("Inbox filters", filters.map(([id, label]) => [id, label, id === "all" ? "/inbox" : `/inbox?group=${id}`]), selected),
    outcome,
    groups.length && selected === "all"
      ? el("div", "ws-stack", ...groups.map(([label, entries]) => section(label, decisionList(entries))))
      : decisionList(groups.flatMap(([, entries]) => entries)),
    reviews?.next && contains("jobs") ? el("div", "ws-actions", link("See all job reviews", "/jobs?group=review")) : null);
  if (heldFocus) (outcome?.querySelector("button") ?? root.querySelector("[aria-current]")).focus({ preventScroll: true });
}

async function settings() {
  titleFor("Settings");
  const fleet = await get("/api/agents").catch(() => null);
  const status = el("p", "", "Checking job availability…");
  status.setAttribute("role", "status");
  const check = button("Check again", refresh);
  let checking = false;
  const chatStatus = el("p", "ws-meta", "Checking ChatGPT…");
  const apiStatus = el("p", "ws-meta", "Checking OpenAI API…");
  apiStatus.id = "settings-openai-status";
  chatStatus.setAttribute("role", "status");
  apiStatus.setAttribute("role", "status");
  const chatConnect = button("Connect ChatGPT", async () => {
    chatConnect.disabled = true;
    try {
      const result = await get("/api/chatgpt/sign-in", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnPath: "/settings#connections" }) });
      location.assign(result.url);
    } catch (error) {
      chatStatus.textContent = error.message;
      chatConnect.disabled = false;
    }
  }, primary);
  const manage = link("Manage ChatGPT usage", "https://chatgpt.com/settings/usage");
  manage.target = "_blank"; manage.rel = "noopener noreferrer";
  const createKey = link("Create OpenAI API key", "https://platform.openai.com/api-keys");
  createKey.target = "_blank"; createKey.rel = "noopener noreferrer";
  const apiKey = el("input");
  apiKey.type = "password"; apiKey.id = "settings-openai-key";
  apiKey.maxLength = 4096; apiKey.autocomplete = "off"; apiKey.spellcheck = false;
  apiKey.setAttribute("aria-describedby", apiStatus.id);
  const apiSave = button("Check and save API key", async () => {
    if (!apiKey.value.trim()) { apiKey.focus(); return; }
    apiSave.disabled = true;
    apiStatus.textContent = "Checking GPT-6 Luna access…";
    try {
      await get("/api/openai", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: apiKey.value }) });
      apiKey.value = "";
      apiStatus.textContent = "GPT-6 Luna access checked.";
      apiSave.textContent = "Check and replace API key";
      await refresh();
    } catch (error) { apiStatus.textContent = error.message; }
    finally { apiSave.disabled = false; }
  }, primary);
  addEventListener("pagehide", () => { apiKey.value = ""; });
  const connections = el("div", "ws-stack-small",
    el("h3", "", "Preferred · ChatGPT plan"),
    el("p", "", "Uses your shared plan for text replies. Review your usage and disable extra credit purchases in ChatGPT if you want to stay within the included allowance."),
    chatStatus, el("div", "ws-actions", chatConnect, manage),
    el("h3", "", "Capped backup · GPT-6 Luna"),
    el("p", "", "Required for authorized work and automatic jobs. The default limit is US$10 per agent per UTC calendar month and US$0.02 per request. Approved lower limits still apply."),
    apiStatus, el("div", "ws-field-row", el("label", "", "OpenAI API key", apiKey)),
    el("div", "ws-actions", apiSave, createKey),
    el("p", "ws-meta", "Connecting a key does not change approved spending limits."),
    link("View agent settings", "/agents"));
  const refreshConnections = async () => {
    const [chat, api] = await Promise.all([get("/api/chatgpt").catch(() => null), get("/api/openai").catch(() => null)]);
    chatStatus.textContent = !chat ? "Couldn’t check ChatGPT." : chat.fixture ? "ChatGPT is disabled in fixture mode." : chat.connected
      ? `Connected as ${chat.email}${chat.model ? ` · ${chat.model}` : " · No eligible model"}` : "Not connected";
    chatConnect.textContent = chat?.connected ? "Reconnect ChatGPT" : "Connect ChatGPT";
    chatConnect.disabled = !chat || chat.fixture;
    apiStatus.textContent = !api ? "Couldn’t check OpenAI API." : chat?.fixture ? "OpenAI API is disabled in fixture mode."
      : api.connected ? "GPT-6 Luna access checked." : "Not connected · Bounded work waits for this connection.";
    apiSave.disabled = !api || Boolean(chat?.fixture);
    apiSave.textContent = api?.connected ? "Check and replace API key" : "Check and save API key";
    apiKey.disabled = apiSave.disabled;
  };
  chatConnect.disabled = apiSave.disabled = apiKey.disabled = true;

  async function refresh() {
    if (checking) return;
    checking = true;
    check.setAttribute("aria-disabled", "true");
    status.textContent = "Checking job availability…";
    const [readiness] = await Promise.all([get("/api/workspace-readiness").catch(() => null), refreshConnections()]);
    status.textContent = readiness?.mode === "real" ? "Real jobs are enabled. Provider calls may incur charges."
      : readiness?.mode === "fixture" ? "This workspace uses a test fixture for jobs."
      : readiness?.mode === "off" ? "Real jobs are off." : "Couldn’t check job availability.";
    checking = false;
    check.removeAttribute("aria-disabled");
  }

  const themeOptions = el("fieldset", "ws-theme-options", el("legend", "", "Theme"));
  for (const [value, label] of [["system", "System"], ["light", "Light"], ["dark", "Dark"]]) {
    const input = el("input");
    input.type = "radio";
    input.name = "appearance-theme";
    input.value = value;
    input.checked = window.archipelagoTheme.preference === value;
    input.addEventListener("change", () => window.archipelagoTheme.setPreference(value));
    themeOptions.append(el("label", "", input, el("span", "", label)));
  }
  document.addEventListener("workspace:theme", () => {
    for (const input of themeOptions.querySelectorAll("input")) {
      input.checked = window.archipelagoTheme.preference === input.value;
    }
  });
  const groups = [
    ["appearance", "Appearance", el("p", "", "Match your device or choose light or dark for this browser."), themeOptions],
    ["availability", "Job availability", status, el("div", "ws-actions", link("How to enable real jobs", "/help#runtime"), check)],
    ["connections", "Agent connections", connections, fleet?.agents.length === 0 ? agentSetupEmpty() : null],
    ["classic", "Classic dashboard", el("p", "", "Open the earlier office view and portfolio overview."), link("Open classic dashboard", "/classic")],
  ];
  const settingsNav = el("nav", "ws-settings-nav", ...groups.map(([id, label]) => link(label, `#${id}`)));
  settingsNav.setAttribute("aria-label", "Settings sections");
  const content = el("div", "ws-settings-content", ...groups.map(([id, label, ...children]) => {
    const group = el("section", "ws-panel ws-settings-section", el("h2", "", label), ...children);
    group.id = id;
    return group;
  }));
  show(heading("Settings", "Manage your local workspace."), el("div", "ws-settings-layout", settingsNav, content));
  await refresh();
}

function help() {
  titleFor("Help");
  const topics = [
    ["setup", "Set up your first agent", "Start with Chief of Staff. Review starting funds, save your receiving details and spending limits, and connect ChatGPT. Add the capped OpenAI API backup in Settings for bounded work.", "/agents/new/chief-of-staff", "Open Chief of Staff setup"],
    ["jobs", "Give an agent a job", "Choose an agent, write a task, and check the preview before selecting Start job. Open Jobs to follow its progress.", "/jobs/new", "Open job setup"],
    ["waiting", "Why a job is waiting", "Queued means waiting for dispatch. Scheduled means a future due time is recorded. An unconfirmed job has a recorded claim, but current execution cannot be verified. Open it for the latest recorded event and any decision needed.", "/jobs", "Open Jobs"],
    ["connection", "Check a model connection", "Connect ChatGPT or manage the capped OpenAI API backup in workspace Settings.", "/settings#connections", "Open connections"],
    ["runtime", "When work uses paid access", "Creating an agent saves its settings. Running a real job or testing a model can cost money. Check job availability and manage limits in the agent’s Money tab.", "/settings", "Check availability"],
    ["reviews", "Review a decision", "Inbox links to the original job, proposal, charge, purchase or sales decision. Review the exact details there before approving. Confirm actual bank settlement before a paid report can start.", "/inbox", "Open Inbox"],
    ["offline", "The dashboard won’t open", "Open Setup Help.html beside Start Archipelago.command. It works while the app is offline. Follow its instructions to check the launcher, then reopen Archipelago.", null, null],
  ];
  show(heading("Help", "Get started and fix common problems."),
    el("nav", "ws-actions", ...topics.map(([id, label]) => link(label, `#${id}`, quiet))),
    el("div", "ws-stack ws-prose", ...[
      ["Setup and first jobs", ["setup", "jobs", "waiting"]],
      ["Connection, approvals and recovery", ["connection", "runtime", "reviews", "offline"]],
    ].map(([group, ids]) => el("section", "ws-help-group", el("h2", "", group), ...ids.map(id => {
      const [, label, copy, href, action] = topics.find(topic => topic[0] === id);
      const topic = el("section", "ws-help-topic", el("h3", "", label), el("p", "", copy), href ? link(action, href) : null);
      topic.id = id;
      return topic;
    })))));
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

let homeMonitoring = false;
function startHomeRefresh() {
  if (homeMonitoring || !homeLastChecked) return;
  homeMonitoring = true;
  let checking = false;
  const check = async () => {
    if (checking || document.hidden) return;
    checking = true;
    try { await home(); }
    catch {
      homeSignature = undefined;
      for (const status of root.querySelectorAll(".ws-status[data-tone=active]")) {
        status.dataset.tone = "warn";
        status.textContent = "Unconfirmed";
      }
      if (!root.querySelector("[data-home-stale]")) {
        const notice = warning(`Can’t refresh Home. Last checked ${localTime(homeLastChecked)}.`);
        notice.dataset.homeStale = "";
        notice.append(" ", button("Try again", check));
        root.querySelector(".ws-heading").after(notice);
      }
    } finally { checking = false; }
  };
  setInterval(check, 15000);
  document.addEventListener("visibilitychange", check);
}

async function load() {
  try {
    if (page === "" || page === "workspace") {
      await home();
      startHomeRefresh();
    }
    else if (page === "agents") await agents();
    else if (page === "jobs" && jobId) {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) clearTimeout(checkTimer);
        else void refreshJob();
      });
      await refreshJob();
    } else if (page === "jobs") await jobs();
    else if (page === "inbox") await inbox();
    else if (page === "settings") await settings();
    else if (page === "help") help();
  } catch {
    show(heading("Couldn’t load this page", "Check that Archipelago is running, then try again."),
      button("Try again", load));
  }
}
void load();
