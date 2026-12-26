import { askChief } from "./command-entry.js";
import { metricText } from "./workspace-dom.js";
import { agentPath, agentSetupEmpty, el, get, heading, jobEvidenceNotices, jobPath, jobRow, jobTitle, lastConfirmedJob, link, localTime, recordedTime, primary, proposalPath, quiet, retainJobEvidence, retainUnavailableJobs, section, showWorkspacePage, warning, workspaceTabs } from "./workspace-ui.js";
import { action, card, expandable, disclosure, searchField as buildSearchField, timeline } from "./workspace-library.js";
import { copyJob, downloadJob, renderJobDraft } from "./job-export.js";
import { createRunActivity, executionPresentation, providerLabel } from "./workspace-run-activity.js";

function updateJobRows(buckets, stages, jobs) {
  const existing = new Map([...buckets.values()].flatMap(({ content }) =>
    [...content.querySelectorAll("li[data-job-key]")].map(item => [item.dataset.jobKey, item])));
  const focused = document.activeElement;
  const now = Date.now();
  for (const [label, matches] of stages) {
    const { content, section } = buckets.get(label);
    const records = jobs.filter(job => matches(job, now));
    if (label === "Finished") records.sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
    if (label === "Scheduled") records.sort((a, b) => a.dueAt - b.dueAt);
    section.hidden = !records.length;
    let list = content.querySelector(":scope > .ws-list");
    if (!list) { list = el("ul", "ws-list"); content.replaceChildren(list); }
    for (const [index, job] of records.entries()) {
      const next = jobRow(job);
      const item = existing.get(next.dataset.jobKey) ?? next;
      existing.delete(next.dataset.jobKey);
      if (item !== next && !item.isEqualNode(next)) {
        const anchor = item.firstElementChild;
        anchor.href = next.firstElementChild.href;
        anchor.replaceChildren(...next.firstElementChild.childNodes);
      }
      if (list.children[index] !== item) list.insertBefore(item, list.children[index] ?? null);
    }
  }
  for (const item of existing.values()) item.remove();
  if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
}

function monitor(check, scope, interval = 2500) {
  let checking = false;
  let timer;
  async function refresh() {
    if (checking || document.hidden || (timer && scope.getRootNode() !== document)) return;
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
  scope.closest("main")?.addEventListener("workspace:activate", refresh);
  void refresh();
}

const jobGroups = [["all", "All"], ["active", "Running / queued"], ["scheduled", "Scheduled"], ["finished", "Finished"], ["review", "Needs review"]];

export async function mountJobs(root, params) {
  if (root.getRootNode() === document) document.title = "Jobs · Mako";
  const group = jobGroups.some(([value]) => value === params.get("group")) ? params.get("group") : "all";
  const fleetRead = get("/api/agents").catch(() => null);
  const practice = link("Try a practice job", "/jobs/walkthrough", quiet);
  const launch = link("New job", "/jobs/new", primary);
  const select = el("select", "", new Option("All agents", ""));
  select.disabled = true;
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
  const searchField = buildSearchField("Search jobs", title, "Job title");
  const search = searchField.querySelector("input");
  search.maxLength = 96;
  search.minLength = 2;
  const form = el("form", "ws-toolbar-form cloud-glass", searchField,
    el("label", "", "Agent", select), el("button", quiet, "Search"));
  form.addEventListener("submit", event => { event.preventDefault(); location.assign(target(group, null, select.value, search.value.trim())); });
  const checked = el("p", "ws-meta", "Checking jobs…");
  const results = el("div", "ws-stack");
  const paging = el("div", "ws-actions");
  const filters = workspaceTabs("Job status filters", jobGroups.map(([key, label]) => [key, label, target(key)]), group);
  const stages = [
    ["Needs review", job => job.state === "needs_review"],
    ["Running", job => job.state === "running" && job.fresh === true],
    ["Unconfirmed execution", job => job.state === "running" && job.fresh !== true],
    ["Queued", (job, now) => job.state === "queued" && job.dueAt <= now],
    ["Scheduled", (job, now) => job.state === "queued" && job.dueAt > now],
    ["Finished", job => ["succeeded", "failed"].includes(job.state)],
  ];
  const buckets = new Map(stages.map(([label]) => {
    const content = el("div");
    return [label, { content, section: card(el("h2", "", label), content) }];
  }));
  for (const item of buckets.values()) { item.section.hidden = true; results.append(item.section); }
  const empty = el("p", "ws-empty", "No jobs in this view.");
  results.append(empty);
  empty.hidden = true;
  const setup = agentSetupEmpty({ centered: true });
  setup.hidden = true;
  const records = el("div", "job-orders");
  const orders = expandable("Orders", el("div", "ws-actions",
    link("New audit", "/jobs/order?view=new", quiet),
    link("Funded implementation", "/jobs/order?view=implementation", quiet),
    link("Sales pipeline", "/jobs/sales", quiet)), records);
  const trigger = orders.querySelector("button");
  async function loadOrders() {
    if (records.childElementCount || records.getAttribute("aria-busy") === "true") return;
    records.setAttribute("aria-busy", "true");
    records.textContent = "Loading orders…";
    try {
      const { renderOrders } = await import("./supplier-orders.js");
      await renderOrders(records);
    } catch {
      records.textContent = "Orders unavailable. Reopen to retry.";
    } finally {
      records.removeAttribute("aria-busy");
    }
  }
  trigger.addEventListener("click", loadOrders);
  checked.setAttribute("data-screen-starting", "");
  showWorkspacePage(root, heading("Jobs", null,
      el("div", "ws-heading-actions", practice, launch)),
    filters, form, checked, results, paging, setup, params.get("orders") === "1" ? orders : null);
  if (params.get("orders") === "1") {
    orders.open = true;
    void loadOrders();
    trigger.focus();
  }
  const fleet = await fleetRead;
  if (fleet) {
    select.append(...fleet.agents.map(agent => new Option(agent.name, agent.id)));
    select.value = selected;
    select.disabled = false;
  }
  let lastChecked;
  let lastJobs = [];
  let nextPage;
  monitor(async () => {
    try {
      const data = await get(`/api/jobs?${request}`);
      lastChecked = Date.now();
      lastJobs = retainUnavailableJobs(lastJobs, data.jobs, data.partial);
      checked.replaceChildren(data.partial?.length ? "Jobs for some agents unavailable · " : "",
        ...(lastJobs.length ? [metricText(lastJobs.length, checked.querySelector(".ws-number") ?? undefined), " on this page · "] : []),
        "Last checked " + localTime(lastChecked));
      setup.hidden = !(fleet?.agents.length === 0 && !data.jobs.length && !data.partial?.length);
      checked.hidden = launch.hidden = !setup.hidden;
      filters.hidden = form.hidden = results.hidden = !setup.hidden;
      empty.hidden = !!lastJobs.length;
      empty.textContent = data.partial?.length ? "No jobs could be read in this view." : "No jobs in this view.";
      updateJobRows(buckets, stages, lastJobs);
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
      updateJobRows(buckets, stages, lastJobs.map(lastConfirmedJob));
    } finally {
      checked.removeAttribute("data-screen-starting");
    }
  }, root);
}

const statusText = {
  succeeded: "Review the result before using it.",
  failed: "The job stopped. Check the recorded details before starting again.",
  needs_review: "This job needs an owner decision before work can continue.",
};

export async function mountJobDetail(root, agentId, jobId) {
  let jobRegions;

  function jobView(job) {
    document.title = "Job details · Mako";
    const set = ["running", "queued"].includes(job.state);
    const due = job.dueAt > Date.now();
    const attempts = job.attempts ?? [];
    const activity = executionPresentation(job);
    const message = job.ownerResolved ? "" : (job.state === "running" && job.fresh !== true ? "Current execution could not be confirmed."
      : job.state === "succeeded" && activity.result.kind !== "committed" ? "No final result was committed."
      : statusText[job.state] ?? (job.state === "queued" && due ? `Scheduled for ${localTime(job.dueAt)}.` : ""));
    if (!jobRegions) {
      const header = heading(jobTitle(job.prompt), job.agentName, askChief("job", job.id, job.agentId));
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
        action("Copy result", async () => { feedback.textContent = await copyJob(lastJob.output); }),
        action("Download result", () => downloadJob(lastJob.output)));
      const result = section("Result", el("div", "", output, exports, feedback));
      const related = el("div", "ws-job-related");
      const instructions = el("pre", "ws-instructions", job.prompt);
      const detail = expandable("Task instructions", instructions);
      detail.classList.add("ws-panel");
      const skillList = el("div", "ws-stack-small");
      const skillDetails = expandable("Pinned skills", skillList);
      skillDetails.classList.add("ws-panel");
      const errorMessage = el("p", "ws-instructions");
      const error = disclosure("Recorded job details", errorMessage);
      error.classList.add("ws-panel");
      const cost = el("p", "ws-muted");
      const requests = timeline([]);
      const dates = timeline([]);
      const costs = expandable("Model costs", cost, requests);
      costs.classList.add("ws-job-history");
      const statusPanel = card(announcement, activity.element, result, sourceNotice, message, actions);
      statusPanel.classList.add("ws-primary", "ws-job-status");
      const body = el("div", "ws-body ws-stack", detail, skillDetails, error, related);
      jobRegions = { activity, announcement, message, checked, actions, result, output, exports, feedback, sourceNotice,
        related, instructions, skillList, skillDetails, error, errorMessage, dates, requests, cost };
      showWorkspacePage(root, link("Back to Jobs", "/jobs", "ws-breadcrumb"), header,
        el("div", "ws-grid ws-job-grid",
          statusPanel,
          body,
          el("aside", "ws-aside ws-stack-small cloud-glass", section("Run details", dates), checked, costs)));
    }
    const view = jobRegions;
    const finished = job.state === "succeeded";
    view.activity.update(activity);
    if (view.announcement.textContent !== activity.label) view.announcement.textContent = activity.label;
    if (view.message.textContent !== message) view.message.textContent = message;
    view.message.hidden = !message;
    if (view.instructions.textContent !== job.prompt) view.instructions.textContent = job.prompt;
    const pins = job.skillPins ?? [];
    const pinSignature = JSON.stringify(pins);
    if (view.skillList.dataset.signature !== pinSignature) {
      view.skillList.replaceChildren(...(pins.length ? pins.map(pin =>
        el("p", "ws-meta", `${pin.name} · ${pin.origin} · ${pin.revision} · ${pin.viewed ? "Viewed" : "Not viewed"}`))
        : [el("p", "ws-meta", "No skills were pinned.")]));
      view.skillList.dataset.signature = pinSignature;
    }
    view.error.hidden = !job.error;
    if (view.errorMessage.textContent !== (job.error ?? "")) view.errorMessage.textContent = job.error ?? "";
    if (job.error && ["failed", "needs_review"].includes(job.state) && lastJob?.state !== job.state) view.error.open = true;
    const finalOutput = activity.result.kind === "committed";
    const partialOutput = activity.result.kind === "provisional";
    const text = activity.result.text;
    view.result.querySelector("h2").textContent = partialOutput ? "Provisional response" : "Result";
    view.result.hidden = !text && set;
    view.exports.hidden = !finalOutput;
    const notices = activity.notices;
    view.sourceNotice.hidden = !notices.length;
    const noticeSignature = JSON.stringify(notices);
    if (view.sourceNotice.dataset.signature !== noticeSignature) {
      view.sourceNotice.replaceChildren(...notices.map(text => el("p", "ws-meta", text)));
      view.sourceNotice.dataset.signature = noticeSignature;
    }
    const sourceSignature = JSON.stringify(job.sources);
    if (view.outputText !== text || view.outputKind !== activity.result.kind || view.sourceSignature !== sourceSignature) {
      const focus = view.output.contains(document.activeElement) ? document.activeElement : null;
      if (text) renderJobDraft(view.output, text, job.sources);
      else view.output.replaceChildren(el("p", "ws-empty", activity.result.kind === "unavailable" ? "Result evidence unavailable." : "No result was recorded."));
      if (focus && focus !== view.output) {
        const replacement = Array.from(view.output.querySelectorAll("a")).find(anchor =>
          anchor.href === focus.href && anchor.textContent === focus.textContent);
        (replacement ?? view.output).focus({ preventScroll: true });
      }
      view.feedback.textContent = "";
      view.outputText = text;
      view.outputKind = activity.result.kind;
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
        const steps = rows.map(([title, value]) => [title, "neutral", value]);
        view[key].replaceChildren(...timeline(steps).children);
        view[key].dataset.signature = signature;
      }
    }
    if (!lastJob || lastJob.state !== job.state || lastJob.proposal !== job.proposal) {
      const next = job.proposal ? link("Review suggested agent", proposalPath(job.id), primary)
        : job.state === "needs_review" ? link("Review this job", `${agentPath(job.agentId)}?tab=jobs#reviews`, primary)
        : set ? action("Check status", refreshJob) : link("Open agent", agentPath(job.agentId), quiet);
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
        showWorkspacePage(root, heading(error.status === 404 ? "Job not found" : "Job unavailable", "Check the link or return to Jobs."), link("Back to Jobs", "/jobs", quiet));
      } else {
        if (!lastJob) showWorkspacePage(root, heading("Couldn’t check this job"));
        if (["running", "queued"].includes(lastJob?.state) && jobRegions) {
          jobRegions.activity.update(executionPresentation(lastJob, { stale: true }));
          jobRegions.announcement.textContent = "Current execution could not be confirmed.";
        }
        if (!root.querySelector("[data-job-stale]")) {
          const notice = warning(lastJob ? `Couldn’t refresh. Last confirmed ${localTime(jobLastChecked)}.` : "Try checking again when the dashboard is available.");
          notice.dataset.jobStale = "";
          notice.append(" ", action("Check status", refreshJob));
          root.prepend(notice);
        }
      }
    } finally {
      jobRequest = false;
      const partial = jobEvidenceNotices(lastJob ?? {}).length > 0;
      if (!document.hidden && (failureCount > 0 || partial || ["running", "queued"].includes(lastJob?.state)))
        checkTimer = setTimeout(refreshJob, failureCount ? Math.min(30000, 5000 * 2 ** failureCount) : 2500);
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(checkTimer);
    else void refreshJob();
  });
  await refreshJob();
}
