import { button, el, jobPath, link } from "./workspace-ui.js";
import { renderAllocation } from "./command-approval.js";

const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"];
const parts = new WeakMap();

// Keep each result mounted while a sibling Job changes. In particular, a
// background completion must not replace a wallet review or its focused control.
export function renderCompound(container, command, respond, draft, blocked) {
  if (command.version !== 1 || !["compound", "clarification"].includes(command.kind)) return false;
  const wallet = (cents, notice) => button("Use Owner wallet", () => {
    notice.textContent = draft(command, "Allocate A$" + (cents / 100).toFixed(2) + " from my Owner wallet");
  }, "command-link");
  let view = parts.get(container);
  if (!view || view.id !== command.requestId || view.blocked !== blocked) {
    const root = el("section", "command-answer");
    root.dataset.commandTurn = command.requestId;
    container.replaceChildren(root);
    view = { id: command.requestId, root, blocked, rows: new Map() };
    parts.set(container, view);
    const scope = command.scopeLabel ?? "All businesses";
    root.append(el("p", "command-note", scope));
    if (command.kind === "clarification") {
      root.append(el("p", "command-lead", command.output));
      if (blocked) return true;
      const actions = el("div", "command-actions");
      const notice = el("p", "command-note");
      notice.setAttribute("role", "status");
      const choose = (label, text) => button(label, async event => {
        if (!event.isTrusted || view.sending) return;
        view.sending = true;
        notice.textContent = "Checking the selected action…";
        try {
          notice.textContent = await respond(command, text) || "";
        } finally { view.sending = false; }
      }, "command-link");
      for (const [i, choice] of (command.choices ?? []).entries()) {
        actions.append(choose(choice.label, "The " + ordinals[i] + " one"));
      }
      if (command.choices?.length === 2) actions.append(choose("Both", "Both"));
      if (command.operationType === "funding_source" && command.amountCents) actions.append(wallet(command.amountCents, notice));
      if (actions.childElementCount) root.append(actions, notice);
    }
  }
  for (const child of command.children ?? []) {
    let row = view.rows.get(child.operationId);
    if (!row) {
      const label = child.label ?? (child.operationType === "finance" ? "Earnings" :
        child.amountCents ? "Funding" : "Request " + (child.ordinal + 1));
      const output = el("p", "");
      const section = el("section", "command-child", el("strong", "", label), output);
      view.root.append(section);
      row = { section, output };
      view.rows.set(child.operationId, row);
      if (child.operationType === "finance") section.append(link("View Finance", "/finance", "command-link"));
      if (!blocked && child.operationType === "funding_source" && child.amountCents) {
        const notice = el("p", "command-note");
        notice.setAttribute("role", "status");
        section.append(wallet(child.amountCents, notice), notice);
      }
      if (!blocked && child.proposalId && child.operationType === "wallet_allocation") {
        output.hidden = true;
        const slot = el("div", "command-review-controls");
        section.append(slot);
        renderAllocation(slot, child.operationId);
      }
    }
    if (row.output.textContent !== child.output) row.output.textContent = child.output;
    if (child.jobId && !row.link) {
      row.link = link("View Job", jobPath("chief-of-staff", child.jobId), "command-link");
      row.link.setAttribute("aria-label", "View Job for " + child.label);
      row.section.append(row.link);
    }
  }
  return true;
}
