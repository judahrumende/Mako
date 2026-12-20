import { el } from "./workspace-dom.js";
import { action as libraryAction, card, status, table } from "./workspace-library.js";
export { el };

export function workspaceIcon(name, className) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (className) svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", `/workspace-icons.svg#${name}`);
  svg.append(use);
  return svg;
}

export function link(label, href, className = "ws-link") {
  const item = el("a", className, label);
  item.href = href;
  return item;
}

export function button(label, action, className = "button button-quiet") {
  if (className === quiet || className === "button") {
    const control = libraryAction(label, action, className === quiet ? "quiet" : "secondary");
    control.classList.add(...className.split(" "));
    return control;
  }
  const item = el("button", className, label);
  item.type = "button";
  item.addEventListener("click", action);
  return item;
}

export const primary = "button button-primary mp-tactile";
export const quiet = "button button-quiet";
export const noAgentsMessage = "You don’t have any agents yet.";

export function agentSetupEmpty({ centered = false } = {}) {
  const title = el("h2", "", "You don’t have any ", el("span", "mako-choice", "agents"), " yet.");
  const action = link("Set up an agent", "/agents/new", primary);
  if (centered) {
    return el("section", "ws-agent-empty mako-setup",
      title, el("p", "", "Your Chief manages work and brings you decisions."), action);
  }
  const panel = card(title, action);
  panel.classList.add("ws-agent-empty");
  return panel;
}

export const agentPath = id => id === "new" ? "/agents?agent=new" : `/agents/${encodeURIComponent(id)}`;
export const jobPath = (agent, id) => `/jobs/${encodeURIComponent(agent)}/${encodeURIComponent(id)}`;
export const fileWorkPath = file => `/agents?${new URLSearchParams({ bot: file.agentId, run: file.jobId, file: file.path })}`;
export const proposalPath = id => `/inbox/worker-proposals/${encodeURIComponent(id)}`;

export const liveInterval = 2500;

// Schedule local observations only. Do not queue missed reads behind slow ones.
export function watchVisible(read, scope) {
  let busy = false;
  async function tick() {
    if (busy || document.hidden || (scope && scope.getRootNode() !== document)) return;
    busy = true;
    try { await read(); } finally { busy = false; }
  }
  setInterval(tick, liveInterval);
  document.addEventListener("visibilitychange", tick);
  scope?.closest("main")?.addEventListener("workspace:activate", tick);
}

// Coalesce simultaneous dashboard reads only. Writes, retries with custom signals
// and reads after completion always go to the server.
const inFlight = new Map();
let pageReads = new AbortController();
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    pageReads.abort();
    inFlight.clear();
  });
  window.addEventListener("pageshow", () => {
    if (pageReads.signal.aborted) pageReads = new AbortController();
  });
}
const sharedReads = new Set(["/api/agents", "/api/businesses", "/api/purchase-notifications",
  "/api/inbox/proposals", "/api/jobs?group=review", "/api/sales/attention", "/api/chief/overview"]);
export async function get(url, options) {
  if (options || !sharedReads.has(url)) return requestJson(url, options);
  if (inFlight.has(url)) return structuredClone(await inFlight.get(url));
  const read = requestJson(url);
  inFlight.set(url, read);
  try { return await read; } finally { if (inFlight.get(url) === read) inFlight.delete(url); }
}

async function requestJson(url, options = {}) {
  const timeout = options.signal ?? AbortSignal.timeout(8000);
  const signal = !options.method || options.method === "GET"
    ? AbortSignal.any([timeout, pageReads.signal]) : timeout;
  // WebKit needs a same-origin referrer policy to retain Origin on writes.
  const response = await fetch(url, { cache: "no-store", mode: "same-origin", keepalive: !options.method,
    ...((options.method && options.method !== "GET") ? { referrerPolicy: "same-origin" } : {}), ...options, signal });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw Object.assign(new Error(data?.error ?? "Couldn’t check the local workspace."), {
    status: response.status, rejection: !response.ok && data?.rejection === true, issue: data?.issue,
  });
  return data;
}

export const localTime = time => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(time);
export const aud = cents => new Intl.NumberFormat(undefined, { style: "currency", currency: "AUD", currencyDisplay: "code" }).format(cents / 100);

export function orderLabel(state) {
  if (state.voided) return "Voided";
  if (state.paymentHeld || state.money.reversedCents || state.money.refundedCents) return "Review payment";
  if (state.accepted !== null) return state.accepted ? "Accepted" : "Declined";
  if (state.deliveryReceipt) return "Delivered";
  if (state.order.kind === "implementation") return state.funded ? "Funded" : "Waiting for funding";
  return state.money.collectedCents ? "Paid" : "Waiting for payment";
}

export function badge(label, tone) {
  const item = status(label, {active:"working", warn:"attention", error:"failed"}[tone] ?? tone);
  item.classList.add("ws-status");
  if (tone) item.dataset.tone = tone;
  return item;
}

export function agentStatus(agent) {
  if (agent.state === "unavailable") return badge("Unavailable", "error");
  if (agent.state === "running") return agent.fresh === true
    ? badge(agent.activity === "Waiting for response" ? agent.activity : "Running", "active") : badge("Unconfirmed", "warn");
  if (agent.needsKey) return badge("Needs a key", "warn");
  if (agent.state === "paused") return badge("Paused");
  if (agent.attentionCount > 0) return badge("Needs review", "warn");
  if (agent.state === "queued" && Date.parse(agent.nextJobAt) > Date.now()) return badge("Scheduled");
  if (agent.state === "queued") return badge("Queued");
  return badge("Idle");
}

export function jobStatus(job) {
  if (job.ownerResolved) return badge("Resolved by owner");
  switch (job.state) {
    case "running": return job.fresh === true ? badge(job.activity === "Waiting for response" ? job.activity : "Running", "active") : badge("Unconfirmed", "warn");
    case "succeeded": return badge(job.hasCommittedOutput === false ? "Completed · No result" : "Completed", "success");
    case "failed": return badge("Failed", "error");
    case "needs_review": return badge("Needs review", "warn");
    case "queued": return badge(new Date(job.dueAt).getTime() > Date.now() ? "Scheduled" : "Queued");
    default: return badge("Check required", "warn");
  }
}

export function ownerResolutionLabel(job) {
  if (!job.ownerResolved) return null;
  const committed = job.hasCommittedOutput ?? Boolean(job.output);
  return `Marked ${job.state} by owner${committed ? "" : " · No committed response"}`;
}

function sameEvidenceScope(previous, current) {
  return previous && current && previous.id === current.id && previous.jobId === current.jobId &&
    previous.agentId === current.agentId && previous.conversationId === current.conversationId;
}

export function retainDelegatedOutput(previous, current) {
  if (current?.status !== "unavailable" || !previous?.files?.length ||
      previous.delegationId !== current.delegationId || previous.originJobId !== current.originJobId ||
      previous.originConversationId !== current.originConversationId || previous.workerId !== current.workerId ||
      previous.workerJobId !== current.workerJobId || previous.workerConversationId !== current.workerConversationId) return current;
  const files = current.retentionPaths ? previous.files.filter(file => current.retentionPaths.includes(file.path)) : previous.files;
  return files.length ? { ...current, files } : current;
}

function retainActivity(previous, current, unavailable, staleEvidence) {
  const key = event => event.boundary ? JSON.stringify([event.boundary, event.at, event.subagentId])
    : JSON.stringify([event.evidenceCategory, event.at, event.subagentId, event.label, event.kind, event.status, event.detail]);
  const known = new Map(current.map(event => [key(event), event]));
  const retained = [];
  const replaced = new Set();
  for (const event of previous) {
    const category = event.evidenceCategory;
    if (!category || !unavailable(category) || event.observation) continue;
    const identity = key(event);
    const replacement = known.get(identity);
    if (replacement && replacement.evidenceCategory !== "job") continue;
    if (replacement) replaced.add(identity);
    staleEvidence.add(category);
    retained.push({ ...event, stale: true,
      detail: category === "attempts" && /^Waiting for .*response$/.test(event.detail || "") ? "Request outcome unconfirmed" : event.detail });
  }
  return retained.length ? [...retained, ...current.filter(event => !replaced.has(key(event)))].sort((left, right) => left.at - right.at) : current;
}

function retainEvidence(previous, current) {
  const staleEvidence = new Set();
  const retained = { ...current };
  const unavailable = category => current.evidenceAvailability?.[category] === "unavailable" || category === "sources" && current.sourcesUnavailable;
  for (const [category, fields] of [
    ["sources", ["sources", "unassociatedSources"]],
    ["attempts", ["attempts"]],
    ["files", ["files"]],
    ["subagents", ["subagents"]],
    ["partialOutput", ["partialOutput"]],
  ]) {
    if (!unavailable(category) || category === "partialOutput" && current.output || !fields.some(field => previous[field]?.length)) continue;
    for (const field of fields) {
      if (!current[field]?.length && previous[field]?.length) {
        retained[field] = previous[field];
        staleEvidence.add(category);
      }
    }
  }
  for (const field of ["activity", "events"]) {
    if (Array.isArray(previous[field]) && Array.isArray(current[field]))
      retained[field] = retainActivity(previous[field], current[field], unavailable, staleEvidence);
  }
  if (staleEvidence.has("attempts") && previous.actualRunner && previous.attempts?.length && !current.actualRunner)
    retained.actualRunner = previous.actualRunner;
  return staleEvidence.size ? { ...retained, staleEvidence: [...staleEvidence] } : current;
}

export function retainJobEvidence(previous, current) {
  if (!sameEvidenceScope(previous, current)) return current;
  let retained = retainEvidence(previous, current);
  if (current.delegations?.length) {
    const prior = new Map((previous.delegations ?? []).map(row => [row.id, row.outputs]));
    retained = { ...retained, delegations: current.delegations.map(row => ({ ...row, outputs: retainDelegatedOutput(prior.get(row.id), row.outputs) })) };
  }
  if (current.evidenceAvailability?.subagents !== "unavailable" && current.subagents?.length) {
    const prior = new Map((previous.subagents ?? []).map(child => [child.id, child]));
    return { ...retained, subagents: current.subagents.map(child => {
      const record = prior.get(child.id);
      return sameEvidenceScope(record, child) ? retainEvidence(record, child) : child;
    }) };
  }
  return retained;
}

export function jobEvidenceNotices(job, categories) {
  const labels = { activity: "Activity records", transitions: "Job transition records", delegatedActivity: "Delegated file read records", attempts: "Provider attempts",
    files: "File records", partialOutput: "Provisional response", research: "Research records",
    mail: "Gmail records", sources: "Source records", subagents: "Subagent records",
    delegatedOutputs: "Delegated output references", delegations: "Assignment records", executionTiming: "Execution timestamps",
    schedules: "Schedule records", chargeReviews: "Model charge review records" };
  const unavailable = new Set([...(job.partialEvidence ?? []), ...(job.sourcesUnavailable ? ["sources"] : []),
    ...Object.entries(job.evidenceAvailability ?? {}).filter(([, status]) => status === "unavailable").map(([category]) => category)]);
  return [...unavailable].filter(category => !categories || categories.includes(category)).map(category => {
    const label = labels[category] ?? "Work evidence";
    return `${label} unavailable.${job.staleEvidence?.includes(category) ? " Showing last confirmed records." : ""}`;
  });
}

export function recordedTime(value) {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? localTime(date) : null;
}

export function jobTime(job) {
  if (["succeeded", "failed"].includes(job.state)) return recordedTime(job.finishedAt) ?? "Completion time unavailable";
  if (job.state === "running") {
    const latest = recordedTime(job.lastEventAt);
    const started = recordedTime(job.startedAt);
    return latest ? `Last execution event ${latest}` : started ? `Started ${started}` : "Execution time unavailable";
  }
  if (job.state === "needs_review") return "Owner decision required";
  const due = recordedTime(job.dueAt);
  return due ? `${new Date(job.dueAt).getTime() > Date.now() ? "Scheduled for" : "Due"} ${due}` : "Due time unavailable";
}
export const defaultAvatar = "penguin";
export const avatarPresets = [defaultAvatar, "initials", "ink", "sage", "rose", "violet"];

const portraits = ["orbit", "drop", "cloud", "peak", "pebble", "berry", "tile"];
export function avatarImage(selection, id="chief-of-staff", business=document.querySelector('meta[name="archipelago-business"]')?.content || "Main business") {
  if (selection === "penguin") {
    const hash = Array.from(id + business).reduce((v,c) => (v * 31 + c.codePointAt(0)) >>> 0, 0);
    const index = id === "chief-of-staff" && business === "Main business" ? 0 : 1 + hash % (portraits.length - 1);
    return "/coast/mascots/" + portraits[index] + ".svg";
  }
  if (typeof selection === "string" && selection.length <= 150000 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(selection)) return selection;
}

export function agentAvatar({ name, id, business, avatar: savedAvatar }, avatarSelection = savedAvatar ?? defaultAvatar) {
  const initials = name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join("").toLocaleUpperCase();
  const avatar = el("span", "ws-avatar", initials || "A");
  avatar.setAttribute("aria-hidden", "true");
  avatar.dataset.tone = String(Array.from(id).reduce((value, char) => value + char.codePointAt(0), 0) % 4);
  if (avatarSelection === "initials") avatar.removeAttribute("data-tone");
  else if (avatarPresets.includes(avatarSelection)) avatar.dataset.tone = avatarSelection;
  const src = avatarImage(avatarSelection, id, business);
  if (src) {
    const image = el("img");
    image.src = src;
    image.alt = "";
    image.addEventListener("error", () => { avatar.textContent = initials || "A"; }, { once: true });
    avatar.replaceChildren(image);
  }
  return avatar;
}

export function row({ title, subtitle, href, end, identity, avatarSelection }) {
  const item = href ? link("", href, "ws-row") : el("div", "ws-row");
  if (identity) item.append(agentAvatar({ name: title, id: identity }, avatarSelection));
  item.append(el("span", "ws-row-text", el("strong", "", title), subtitle ? el("small", "", subtitle) : null));
  if (end) item.append(end);
  return el("li", "", item);
}

export function rowList(rows, empty) {
  return rows.length ? el("ul", "ws-list", ...rows) : el("p", "ws-empty", empty);
}

export function jobTitle(prompt) {
  const line = prompt.trim().split(/\r?\n/u)[0].replace(/\s+/gu, " ");
  const sentence = /^.{8,72}?[.!?](?=\s|$)/u.exec(line)?.[0];
  if (sentence) return sentence;
  if (line.length <= 64) return line || "Agent job";
  const space = line.lastIndexOf(" ", 64);
  return line.slice(0, space > 35 ? space : 64) + "…";
}

const jobKey = job => `${job.agentId}/${job.id}`;

export function lastConfirmedJob(job) {
  return { ...job, lastConfirmed: true, fresh: false,
    activity: job.state === "running" ? "Last activity unconfirmed" : job.activity };
}

export function retainUnavailableJobs(previous, current, partial = []) {
  if (!previous?.length || !partial.length) return current;
  const keys = new Set(current.map(jobKey));
  return [...current, ...previous.filter(job => partial.includes(job.agentId) && !keys.has(jobKey(job))).map(lastConfirmedJob)];
}

export function jobRow(job) {
  const item = row({
    title: jobTitle(job.title ?? job.prompt ?? ""),
    subtitle: [job.agentName, job.activity, jobTime(job), job.lastConfirmed ? "Last confirmed" : null].filter(Boolean).join(" · "),
    href: jobTarget(job), end: jobStatus(job),
  });
  item.dataset.jobKey = jobKey(job);
  return item;
}

export const jobTarget = job => job.conversationId
  ? job.agentId === "chief-of-staff" ? `/chief?chat=${encodeURIComponent(job.conversationId)}`
    : `/agents?bot=${encodeURIComponent(job.agentId)}&chat=${encodeURIComponent(job.conversationId)}`
  : jobPath(job.agentId, job.id);

export function showWorkspacePage(root, ...nodes) {
  root.replaceChildren(...nodes.filter(Boolean));
  root.setAttribute("aria-busy", "false");
}

export function workspaceTabs(label, items, current) {
  const result = el("nav", "ws-tabs", ...items.map(([id, text, path]) => {
    const item = link(text, path);
    return id === current ? setCurrent(item) : item;
  }));
  result.setAttribute("aria-label", label);
  return result;
}

export function heading(title, description, action) {
  return el("header", "ws-heading", el("div", "", el("h1", "", title), description ? el("p", "", description) : null), action);
}

export function section(title, child, action) {
  return el("section", "", el("div", "ws-section-head", el("h2", "", title), action), child);
}

export function setCurrent(item) {
  item.setAttribute("aria-current", "page");
  return item;
}

export function warning(message) {
  const notice = el("p", "ws-warning", message);
  notice.setAttribute("role", "status");
  return notice;
}

export const pendingKey = "archipelago.pending-run";
export function readAgentJobDraft(id) {
  try { return (sessionStorage.getItem(`archipelago.agent-job-draft:${id}`) ?? "").slice(0, 4000); }
  catch { return ""; }
}

export function saveAgentJobDraft(id, text) {
  try {
    const key = `archipelago.agent-job-draft:${id}`;
    if (text) sessionStorage.setItem(key, text.slice(0, 4000));
    else sessionStorage.removeItem(key);
  } catch {}
}

export function readPendingRun() {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey) ?? "null");
    if (/^[a-z][a-z0-9-]{0,31}$/.test(value?.agent ?? "") &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value?.requestId ?? "")) {
      return { agent: value.agent, requestId: value.requestId };
    }
  } catch {}
}

export function jobProgress(job, track = el("ol", "ws-job-progress")) {
  const status = jobStatus(job);
  const stage = job.state === "queued" ? 0 : job.state === "succeeded" ? 2 : 1;
  const step = status.textContent;
  if (!track.childElementCount) {
    track.setAttribute("aria-label", "Job progress");
    track.append(...["Start", "Work", "Result"].map(label => el("li", "", label)));
  }
  if (track.dataset.step === step && track.dataset.stage === String(stage)) return track;
  track.dataset.step = step;
  track.dataset.stage = String(stage);
  track.dataset.tone = status.dataset.tone ?? "neutral";
  [...track.children].forEach((item, index) => {
    if (index === stage) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
    item.textContent = index === stage ? step : ["Start", "Work", "Result"][index];
  });
  return track;
}

export function comparisonBar(value, maximum, target) {
  const bar = el("span", "ws-comparison-bar", el("span", ""));
  bar.setAttribute("aria-hidden", "true");
  bar.style.setProperty("--bar-value", `${value / maximum * 100}%`);
  if (target !== undefined) {
    bar.classList.add("ws-target-bar");
    bar.style.setProperty("--bar-target", `${target / maximum * 100}%`);
  }
  return bar;
}

const supplierPrice = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const supplierDelta = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", signDisplay: "exceptZero" });
const changeKinds = ["Price changed", "Added", "Missing"];

function supplierChange({ beforeCents, afterCents }) {
  return beforeCents === null ? 1 : afterCents === null ? 2 : 0;
}

function priceChangeLabel(before, after) {
  const change = after - before;
  const amount = supplierDelta.format(change / 100);
  if (before <= 0) return el("span", "ws-price-delta", amount);
  const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });
  return el("span", "ws-price-delta", amount, el("small", "ws-meta", percent.format(change / before)));
}

function pricedItem({ sku, beforeCents, afterCents }, scale) {
  const before = beforeCents === null ? "—" : supplierPrice.format(beforeCents / 100);
  const after = afterCents === null ? "—" : supplierPrice.format(afterCents / 100);
  if (beforeCents === null || afterCents === null) {
    return el("li", "ws-price-item", el("strong", "", sku),
      el("span", "", beforeCents === null ? `Added at ${after}` : `Missing · Was ${before}`));
  }
  const comparison = el("div", "ws-price-comparison",
    el("span", "ws-price-pair", el("span", "", `Was ${before}`), el("span", "", `Now ${after}`)));
  if (scale > 0) {
    const axis = el("span", "ws-price-axis", el("span", "ws-price-connector"),
      el("span", "ws-price-marker ws-price-before"), el("span", "ws-price-marker ws-price-after"));
    axis.setAttribute("aria-hidden", "true");
    axis.style.setProperty("--price-before", `${beforeCents / scale * 100}%`);
    axis.style.setProperty("--price-after", `${afterCents / scale * 100}%`);
    comparison.append(axis);
  }
  return el("li", "ws-price-item", el("strong", "", sku), comparison, priceChangeLabel(beforeCents, afterCents));
}

function priceTable(changes) {
  const price = value => value === null ? "—" : supplierPrice.format(value / 100);
  const rows = changes.map(({sku, beforeCents, afterCents}) => {
    const kind = supplierChange({ beforeCents, afterCents });
    return [sku, price(beforeCents), price(afterCents), kind === 0 ? priceChangeLabel(beforeCents, afterCents) : changeKinds[kind]];
  });
  const scroll = table(["Item", "Old price", "New price", "Change"], rows, "Prices in USD", { rowHeaders: true });
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", "Supplier comparison rows");
  return scroll;
}

export function supplierComparison(changes) {
  if (!changes.length) return el("p", "", "No differences found.");
  const groups = [[], [], []];
  let scale = 0;
  for (const change of changes) {
    const kind = supplierChange(change);
    groups[kind].push(change);
    if (kind === 0) scale = Math.max(scale, change.beforeCents, change.afterCents);
  }

  const summary = el("dl", "ws-comparison-summary");
  const preview = el("ul", "ws-price-visual");
  const status = el("p", "ws-meta"); status.setAttribute("role", "status");
  const details = el("details", "ws-price-details", el("summary", "", "View all differences"));
  details.addEventListener("toggle", () => {
    if (details.open && details.childElementCount === 1) details.append(priceTable(changes));
  });
  let selected = null;
  const labels = ["Price changes", "Added", "Missing"];
  const filters = labels.map((label, index) => {
    const control = button(label, () => {
      selected = selected === index ? null : index;
      render();
    }, "ws-price-filter");
    control.setAttribute("aria-label", `${label}, ${groups[index].length}`);
    summary.append(el("div", "", el("dt", "", control), el("dd", "", String(groups[index].length))));
    return control;
  });

  function render() {
    filters.forEach((control, index) => control.setAttribute("aria-pressed", String(selected === index)));
    const shown = selected === null
      ? [...groups[0].slice(0, 4), ...groups[1].slice(0, 1), ...groups[2].slice(0, 1)]
      : groups[selected].slice(0, 8);
    const count = selected === null ? changes.length : groups[selected].length;
    const plotted = scale > 0 && shown.some(change => supplierChange(change) === 0);
    const range = plotted ? ` · USD scale 0–${supplierPrice.format(scale / 100)}` : "";
    status.textContent = `Showing ${shown.length} of ${count}${selected === null ? " differences" : ` · ${labels[selected]}`}${range}`;
    preview.replaceChildren(...shown.map(change => pricedItem(change, scale)));
    preview.hidden = !shown.length;
  }
  render();
  return el("div", "ws-supplier-comparison", summary, status, preview, details);
}
