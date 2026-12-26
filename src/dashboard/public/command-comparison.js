import { action, field } from "./workspace-library.js";
import { el } from "./workspace-ui.js";

// Only the authenticated server resolves amounts, scope and references. Keep
// financial follow-ups on the local route even when no model is connected.
export function fundingQuestion(text, conversation) {
  if (/^(?:yes(?:,? do it)?|do it|go ahead(?: with that)?|let['’]s do that|proceed with that)[.!?]*$/i.test(text)) {
    return conversation?.messages.some(message => message.command?.kind === "simulation") ?? false;
  }
  return /(?:\$|\bAUD\b)/i.test(text) &&
    /^(?:chief,? )?(?:please )?(?:what|how|if|suppose|imagine|simulate|model|compare|would|(?:now )?try|and|use|recalculate)\b/i.test(text);
}

function inputAmount(value, minimum) {
  const match = /^(?:A?\$)?(\d{1,7})(?:\.(\d{1,2}))?$/i.exec(value.trim());
  if (!match) return;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (cents >= minimum && cents <= 100_000_000) return cents;
}

export function bindComparisonEditor(root, controller, enabled) {
  root.addEventListener("command-action", event => {
    if (event.detail?.action !== "edit_assumptions" || !enabled()) return;
    const { state } = controller;
    const { conversation, selection } = state;
    const command = conversation?.messages.find(message => message.id === event.detail.requestId)?.command;
    if (!command || command.kind !== "simulation" || command.currency !== "AUD" || conversation.archived ||
        command.operationId !== event.detail.operationId || command.conversationId !== selection.id ||
        state.busy || state.pending.length || state.historyError) return;
    event.preventDefault();
    editAssumptions(command, event.target, async text => {
      if (!enabled() || state.selection.id !== command.conversationId) return "Reopen this simulation before recalculating.";
      const id = await controller.submit({ text, workMode: "text", command: true, referenceId: command.requestId });
      if (!id) return state.composerError || "Finish the pending message and try again.";
      if (!state.pending.length && state.composerError) return state.composerError;
    });
  });
}

function editAssumptions(command, trigger, submit) {
  const seed = command.rows[0].recorded;
  const target = command.mode === "to";
  const current = target ? command.rows[0].calculated : command.assumptions.additionalOperatingCents;
  const currentReserve = command.rows.find(row => row.key === "reserve").calculated;
  const amountField = field(target ? "Target operating funds (AUD)" : "Additional operating funds (AUD)",
    { value: current == null ? "" : String(current / 100) });
  const reserveField = field("Protected reserve (AUD)", { value: String(currentReserve / 100) });
  const amount = amountField.querySelector("input");
  const reserve = reserveField.querySelector("input");
  const notice = el("p", "command-note");
  notice.setAttribute("role", "status");
  const cancel = action("Cancel", () => dialog.close(), "quiet");
  const calculate = action("Recalculate", null, "primary");
  calculate.type = "submit";
  const form = el("form", "command-assumptions",
    el("h3", "", "Edit assumptions"),
    el("p", "command-note", "Simulation only. Your wallet, reserve and spending limits won’t change."),
    amountField, reserveField, notice, el("div", "command-actions", cancel, calculate));
  const dialog = el("dialog", "command-detail", form);
  dialog.setAttribute("aria-label", "Edit assumptions");
  notice.id = "comparison-" + command.requestId;
  for (const input of [amount, reserve]) {
    input.inputMode = "decimal";
    input.required = true;
    input.autocomplete = "off";
    input.setAttribute("aria-describedby", notice.id);
  }
  function validate() {
    const value = inputAmount(amount.value, target ? seed + 1 : 1);
    const retained = inputAmount(reserve.value, 0);
    const tooHigh = value != null && retained > (target ? value : seed + value);
    for (const [input, invalid] of [[amount, value == null], [reserve, retained == null || tooHigh]]) {
      if (invalid) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
    calculate.disabled = value == null || retained == null || tooHigh;
    notice.textContent = tooHigh ? "The reserve can’t exceed the simulated operating funds."
      : calculate.disabled ? (target ? "Enter a target above the recorded funds and a valid reserve."
        : "Enter a positive contribution and a reserve of zero or more, with up to two decimal places.") : "";
    if (!calculate.disabled) return "Recalculate with A$" + value / 100 + (target ? " total" : " more") +
      " and a protected reserve of A$" + retained / 100 + ".";
  }
  form.addEventListener("input", validate);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (calculate.disabled) return;
    const text = validate();
    if (!text) return;
    amount.disabled = reserve.disabled = cancel.disabled = calculate.disabled = true;
    notice.textContent = "Recalculating…";
    const error = await submit(text);
    if (!error) return dialog.close();
    amount.disabled = reserve.disabled = cancel.disabled = calculate.disabled = false;
    notice.textContent = error;
    amount.focus();
  });
  dialog.addEventListener("cancel", event => { if (cancel.disabled) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
  }, { once: true });
  document.body.append(dialog);
  validate();
  dialog.showModal();
  amount.select();
}
