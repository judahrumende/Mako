import { button, el, get, link } from "./workspace-ui.js";
import { chiefPosition, selectedTurn } from "./command-continuity.js";
import { money, observed } from "./command-answer.js";

const explanations = {
  seed: "Starting capital saved in the operating budget. Available cash can be lower after reserves and commitments.",
  reserve: "The protected amount stays in the budget and is excluded from spendable cash.",
  pilotCeiling: "This simulation assumes the initial pilot ceiling. The current policy is unverified. Remaining spending authority is unknown.",
  additionalProfit: "We can’t attribute additional sales to funding or verify the associated costs and delivery capacity.",
  additionalOwnerPayout: "An additional payout depends on verified profit, settlement and payout timing.",
  spendable: "Available cash after the protected reserve, commitments and holds.",
  customerPayments: "Net customer payments exclude test payments and reflect recorded refunds.",
  settlement: "Confirmed settlements exclude reversed receipts.",
  providerCosts: "Confirmed model charges are recorded in US dollars, separately from Australian dollar amounts.",
  approvedPurchases: "Total commitments less purchases already paid.",
  paidPurchases: "Payments recorded against approved purchases.",
  cashExpenses: "Cash expenses in the reconciled cost review.",
  labor: "Labour costs in the reconciled cost review.",
  holds: "Funds held back in the reconciled cost review.",
  otherCommitments: "Other commitments in the reconciled cost review.",
  profit: "Reconciled revenue less verified expenses. Missing settlement or costs prevent a reliable total.",
  ownerReceipts: "Verified Owner receipts since commercial launch, excluding reversals. Wallet deposits and allocations are excluded.",
  weeklyGap: "A$1,000 less verified payouts since commercial launch, down to zero. The target covers seven days.",
  monthlyGap: "A$30,000 less verified payouts since commercial launch, down to zero. The target covers one calendar month.",
};
const sourceNames = { finance: "Finance", policy: "Pilot policy", cohort: "Demand evidence", portfolio: "Business review" };
const values = { recorded: "Recorded", calculated: "Calculated", estimated: "Estimated" };
const amount = (claim, key) => claim.subcent ? "Under US$0.01" : money(claim[key], claim.currency);

function figures({ claim, source }) {
  const list = el("dl");
  for (const [key, label] of Object.entries(values)) {
    if (Object.hasOwn(claim, key)) list.append(el("dt", "", key === "recorded" && source.availability === "assumption" ? "Assumed" : label), el("dd", "", amount(claim, key)));
  }
  if (claim.additionalOperatingCents) {
    list.append(el("dt", "", "Assumed increase"), el("dd", "", money(claim.additionalOperatingCents, claim.currency)));
  }
  const when = observed(source.observedAt);
  const revision = el("details", "command-revision", el("summary", "", "Revision"),
    el("code", "", source.revision || "No revision available"));
  return el("section", "command-figures", list,
    el("p", "command-note", sourceNames[source.kind], " · ", when || "No observation available",
      source.availability === "partial" ? " · Partial coverage" : null), revision);
}

function equation(claim) {
  return el("p", "command-equation", amount(claim, "recorded") + " + " +
    money(claim.additionalOperatingCents, claim.currency) + " = " + amount(claim, "calculated"));
}

function render(data, label, recalculate) {
  const { claim, correction, source, latest } = data;
  const heading = el("h3", "", label);
  const how = source.kind === "portfolio" ? "Net across seven complete Perth trading days. A$700 qualifies for review."
    : explanations[claim.key];
  const content = [heading, figures(data)];
  if (claim.additionalOperatingCents) content.push(equation(claim));
  if (how) content.push(el("p", "", how));
  if (claim.reason && !claim.reason.startsWith("insufficient_")) {
    const reason = claim.reason === "pre_launch" ? "Commercial launch hasn’t been recorded." :
      claim.reason === "missing_trading_days" ? "Complete trading days or reconciled costs are missing." :
      "Unknown · " + claim.reason.replaceAll("_", " ");
    content.push(el("p", "command-note", reason));
  }
  if (correction) {
    content.push(el("section", "command-correction", el("h3", "", "Correction"),
      el("p", "", "Originally reported " + amount(claim, "recorded") + ". Corrected total " + money(correction.recorded, claim.currency) + "."),
      el("p", "command-note", "Receipt reversed · ", observed(correction.at))));
  }
  if (latest && (!correction || correction.recorded !== latest.claim.recorded)) {
    content.push(el("h3", "", "Updated evidence"), figures(latest), el("p", "command-note", "The original answer is unchanged."));
  } else if (data.freshness === "stale") {
    content.push(el("p", "command-note", "These figures are over a minute old. Checked again ", observed(data.checkedAt), "."));
  }
  if (data.recalculate && recalculate) content.push(button("Recalculate", recalculate, "chief-control"));
  if (!recalculate) {
    const updated = latest?.claim ?? claim;
    content.push(el("h3", "", "Recalculated · No changes made"),
      updated.additionalOperatingCents ? equation(updated) : figures(latest ?? data));
  }
  const destination = data.href.startsWith("/finance") ? "Finance" : data.href === "/agents" ? "Agents" : "Sales";
  content.push(link("Open " + destination, data.href, "ws-link"));
  return content;
}

// Reuse the Chief inspector host. Its existing dock, modal, swipe, profile and
// focus management continue to own presentation at every width.
export function mountCommandInspector({ dialog, title, scroll, thread, open, syncScrollEdge, announce, enabled, positionChanged }) {
  const body = el("div", "chief-dialog-body command-evidence");
  body.hidden = true;
  body.setAttribute("aria-live", "polite");
  dialog.append(body);
  const normalTitle = title.textContent;
  let active;
  const turn = id => thread.conversation?.messages.find(item => item.id === id)?.command;
  const section = id => [...scroll.querySelectorAll("[data-command-turn]")].find(node => node.dataset.commandTurn === id);
  const controlFor = (container, row) => [...container?.querySelectorAll("[data-command-source]") ?? []]
    .find(node => node.dataset.commandSource === row?.source && node.dataset.commandRow === row?.key);
  const offset = node => node.getBoundingClientRect().top - scroll.getBoundingClientRect().top;

  function restoreTarget(state) {
    const answer = section(state.requestId);
    const control = state.origin?.isConnected ? state.origin : controlFor(answer, turn(state.requestId)?.rows[state.index]);
    const target = control || answer || scroll;
    if (!control) {
      target.tabIndex = -1;
      announce("That evidence link is no longer available.");
    }
    if (scroll.contains(target)) {
      scroll.scrollTop += offset(target) - state.offset;
      syncScrollEdge();
    }
    target.focus({ preventScroll: true });
  }

  function show(command, index, origin, position) {
    const row = command.rows[index];
    const { requestId, conversationId, operationId } = command;
    const sourceId = row.source;
    const state = { requestId, conversationId, operationId, sourceId, index, origin, offset: position,
      abort: new AbortController() };
    active?.abort.abort();
    active = state;
    title.textContent = "Evidence";
    title.tabIndex = -1;
    dialog.dataset.evidence = "";
    body.hidden = false;
    body.replaceChildren(el("p", "command-note", "Checking evidence…"));
    open(origin);
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
    const query = new URLSearchParams({ conversationId, operationId, row: row.key });
    const url = "/api/chief/commands/" + encodeURIComponent(requestId) + "/sources/" + encodeURIComponent(sourceId) + "?" + query;
    function recalculate() {
      const detail = { requestId, conversationId, operationId, action: "recalculate" };
      const unhandled = origin.dispatchEvent(new CustomEvent("command-action", { bubbles: true, cancelable: true, detail }));
      if (!unhandled) return dialog.close();
      // Without linked simulations, a fresh read can still show the arithmetic.
      // Never synthesise a message or use a paid composer as a fallback.
      title.focus({ preventScroll: true });
      body.replaceChildren(el("p", "command-note", "Checking the latest figures…"));
      void load(true);
    }
    async function load(recalculating) {
      try {
        const data = await get(url, { signal: AbortSignal.any([state.abort.signal, AbortSignal.timeout(8000)]) });
        if (active !== state || !dialog.open || thread.conversation?.id !== conversationId) return;
        body.replaceChildren(...render(data, origin.textContent, recalculating ? null : recalculate));
      } catch {
        if (active === state) body.replaceChildren(el("p", "", "This evidence is unavailable."));
      }
    }
    void load(false);
  }

  document.addEventListener("command-source", event => {
    if (!enabled() || event.defaultPrevented || !event.detail) return;
    const { requestId, conversationId, operationId, sourceId, rowKey } = event.detail;
    const command = turn(requestId);
    const origin = event.target.closest("[data-command-source]");
    if (!scroll.isConnected || !origin || !command || command.conversationId !== conversationId || command?.operationId !== operationId) return;
    const index = command.rows.findIndex(row => row.source === sourceId && row.key === rowKey);
    if (index < 0) return;
    event.preventDefault();
    const url = new URL(location.href);
    const position = offset(origin);
    for (const [key, value] of Object.entries({ chat: conversationId, turn: requestId, operation: operationId,
      source: sourceId, claim: index })) url.searchParams.set(key, value);
    const state = { ...history.state, commandEvidence: { index, offset: position } };
    if (active) history.replaceState(state, "", url);
    else history.pushState(state, "", url);
    positionChanged();
    show(command, index, origin, position);
  });

  function close() {
    if (dialog.open || !active) return;
    const previous = active;
    active = undefined;
    previous.abort.abort();
    body.hidden = true;
    body.replaceChildren();
    title.textContent = normalTitle;
    title.removeAttribute("tabindex");
    delete dialog.dataset.evidence;
    const url = new URL(location.href);
    if (url.searchParams.get("turn") === previous.requestId && url.searchParams.has("source")) {
      if (history.state?.commandEvidence) history.back();
      else {
        for (const key of ["source", "claim"]) url.searchParams.delete(key);
        history.replaceState(history.state, "", url);
      }
    }
    positionChanged();
    restoreTarget(previous);
  }
  dialog.addEventListener("close", close);
  function restore() {
    if (!scroll.isConnected) return;
    const position = chiefPosition(new URLSearchParams(location.search));
    const command = position?.source && thread.conversation && selectedTurn(thread.conversation, position)?.command;
    const id = position?.turn;
    const source = position?.source;
    if (active && (!enabled() || !command || active.requestId !== id || active.sourceId !== source ||
        active.conversationId !== thread.selection.id || position.claim != null && active.index !== Number(position.claim))) dialog.close();
    if (!enabled() || !command || active || command.conversationId !== thread.selection.id) return;
    const index = position.claim != null ? Number(position.claim) : command.rows.findIndex(row => row.source === source);
    const row = command.rows[index];
    if (!row || row.source !== source) return;
    const answer = section(id);
    let origin = controlFor(answer, row);
    if (history.state?.commandTable) {
      if (!document.querySelector(".command-detail[open]")) {
        answer?.querySelector("[data-command-comparison]")?.dispatchEvent(new Event("restore-command-table"));
      }
      origin = controlFor(document.querySelector(".command-detail[open]"), row);
      origin?.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
    if (!origin) return;
    const savedOffset = history.state?.commandEvidence?.offset ?? 16;
    if (scroll.contains(origin)) {
      scroll.scrollTop += offset(origin) - savedOffset;
      syncScrollEdge();
    }
    show(command, index, origin, savedOffset);
  }
  window.addEventListener("popstate", () => {
    positionChanged();
    restore();
  });
  window.addEventListener("pagehide", () => {
    active?.abort.abort();
    body.replaceChildren();
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted || !active) return;
    active = undefined;
    restore();
  });
  return restore;
}
