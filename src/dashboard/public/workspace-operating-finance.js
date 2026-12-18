import { audNumber } from "./workspace-numbers.js";
import { button, el, get, link } from "./workspace-ui.js";
import { card, grow, meta, row as inline, status } from "./workspace-library.js";
import { expenseDecisionCard } from "./workspace-expense-requests.js";

const moneyRow = (title, amount) => inline(grow(title), Number.isFinite(amount) ? audNumber(amount) : "Unknown");
const identified = (node, id) => { node.id = id; return node; };
const post = (body) => get("/api/operating-expenses", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ ...body, confirm: true }) });

function evidenceForm(title, fields, submitText, save, refresh) {
  const form = el("form", "ar-stack");
  const values = {};
  for (const [key, label, type] of fields) {
    const input = el("input", "");
    input.type = type;
    input.required = true;
    input.autocomplete = "off";
    if (type === "number") { input.min = "0.01"; input.step = "0.01"; }
    if (type === "date") input.max = new Date().toISOString().slice(0, 10);
    values[key] = input;
    form.append(el("label", "", label, input));
  }
  const verified = el("input", "");
  verified.type = "checkbox";
  verified.required = true;
  const notice = el("p", "ws-meta");
  notice.setAttribute("role", "status");
  const submit = el("button", "button button-primary", submitText);
  submit.type = "submit";
  form.append(el("label", "", verified, " I checked the exact amount and transaction on the bank or provider statement."), submit, notice);
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await save(Object.fromEntries(Object.entries(values).map(([key, input]) => [key, input.value])));
      await refresh();
    } catch (error) {
      notice.textContent = error.message || "Couldn’t verify the save. Reload before trying again.";
      submit.disabled = false;
    }
  };
  return el("details", "", el("summary", "", title), form);
}

function manualTransfer(row, refresh) {
  if (row.awaitingStatement) return meta("Awaiting statement evidence.");
  const amount = `${row.currency} ${(row.amountCents / 100).toFixed(2)}`;
  const reference = row.id;
  const notice = el("p", "ws-meta");
  notice.setAttribute("role", "status");
  const copy = button("Copy transfer details", async () => {
    try { await navigator.clipboard.writeText(`${row.service} · ${amount} · Reference ${reference}`); notice.textContent = "Details copied."; }
    catch { notice.textContent = "Copy the details shown above."; }
  });
  const check = el("input", ""); check.type = "checkbox";
  const mark = button("Mark awaiting statement", async () => {
    mark.disabled = true;
    try { await post({ action: "await-statement", id: row.id, initiated: true }); await refresh(); }
    catch (error) { notice.textContent = error.message; }
  });
  mark.disabled = true;
  check.onchange = () => { mark.disabled = !check.checked; };
  return el("details", "", el("summary", "", "Manual transfer checklist"),
    meta(`${row.service} · ${amount} · Reference ${reference}`),
    meta("Verify the vendor bank details independently, then transfer through your bank. Record the statement transaction after payment clears."),
    copy, el("label", "", check, " I initiated this exact transfer."), mark, notice);
}

function releaseReservation(id, refresh) {
  const check = el("input", "");
  check.type = "checkbox";
  const feedback = el("p", "ws-meta");
  feedback.setAttribute("role", "status");
  const release = button("Release reservation", async () => {
    release.disabled = true;
    try { await post({ action: "release", id, noPaymentInitiated: true }); await refresh(); }
    catch (error) { feedback.textContent = error.message; release.disabled = !check.checked; }
  });
  release.disabled = true;
  check.addEventListener("change", () => { release.disabled = !check.checked; });
  return el("details", "", el("summary", "", "Release unspent reservation"),
    el("label", "", check, " I verified that no payment was initiated."), release, feedback);
}

export async function operatingFinance() {
  try {
    const position = await get("/api/operating-expenses");
    const panel = card();
    panel.id = "operating-funds";
    async function refresh() {
      const next = await operatingFinance();
      panel.replaceWith(next);
    }
    const allocation = position.allocation;
    panel.append(el("h2", "", "Operating funds and payouts"));
    if (!position.configured) {
      panel.append(meta("Starting funds are not configured."), link("Set up funds", "/settings"));
      return panel;
    }
    panel.append(meta("Allocations are calculated from reconciled earnings. Only verified bank receipts count as payouts."));
    if (!position.reconciled) panel.append(status("Earnings and available growth funds need reconciliation.", "attention"));
    if (allocation) {
      const additional = position.reconciled ? Math.max(0, allocation.ownerCents - allocation.minimumCents) : null;
      panel.append(moneyRow("Minimum by " + new Date(allocation.deadline).toLocaleDateString(), allocation.minimumCents),
        moneyRow("Verified Owner payouts", position.verifiedPayoutCents),
        moneyRow("Minimum still due", allocation.outstandingCents),
        moneyRow("Additional Owner share", additional),
        moneyRow("Owner allocation", position.reconciled ? allocation.ownerCents : null),
        moneyRow("Growth allocation", position.reconciled ? allocation.growthCents : null),
        moneyRow("Additional reserve", position.reconciled ? allocation.reserveCents : null));
    }
    if (position.pendingPayoutCents) panel.append(moneyRow("Payout awaiting receipt or recovery", position.pendingPayoutCents));
    if (position.restorationCents) panel.append(moneyRow("Returned payouts to restore", position.restorationCents));
    if (position.legacyPayoutCents) panel.append(status("Earlier payouts need independent statement verification.", "attention"));
    if (position.calendar?.length) {
      panel.append(el("details", "", el("summary", "", "Owner payout calendar"),
        ...position.calendar.map(milestone => card(
          meta(`${new Date(milestone.deadline).toLocaleDateString()} · ${milestone.status}`),
          moneyRow("Cumulative minimum", milestone.minimumCents), moneyRow("Confirmed by deadline", milestone.receivedCents),
          moneyRow("Shortfall", milestone.shortfallCents)))));
    }
    panel.append(meta("No automatic vendor payment route is connected. Reserve funds here and record payment after checking the statement."));
    panel.append(moneyRow("Available operating funds", position.availableCents),
      moneyRow("Reserved expenses", position.reservedCents), moneyRow("Settled operating expenses", position.spentCents),
      inline(grow("Estimated funded days"), Number.isFinite(position.fundedDays) ? String(position.fundedDays) : "Insufficient evidence"),
      inline(grow("Earnings coverage of paid expenses"), Number.isFinite(position.earningsCoveragePercent) ? `${position.earningsCoveragePercent}%` : "Insufficient evidence"));
    if (position.monthly?.length) {
      panel.append(el("details", "", el("summary", "", "Monthly results"),
        ...position.monthly.map(month => card(el("h3", "", month.month), moneyRow("Receipts", month.receiptsCents),
          moneyRow("Expenses", month.expensesCents), moneyRow("Reconciled Profit", month.profitCents)))));
    }
    if (position.renewals?.length) {
      panel.append(el("h3", "", "Upcoming renewals"));
      for (const renewal of position.renewals) {
        const expense = position.expenses.find(row => row.id === renewal.id);
        const feedback = el("p", "ws-meta");
        feedback.setAttribute("role", "status");
        panel.append(card(el("h4", "", expense?.service ?? "Operating service"),
          meta(`${renewal.cadence} · ${new Date(renewal.nextAt).toLocaleDateString()}`),
          button("Stop future renewal requests", async () => {
            try { await post({ action: "cancel-renewal", id: renewal.id }); await refresh(); }
            catch (error) { feedback.textContent = error.message; }
          }), meta("Provider cancellation must be confirmed separately."), feedback));
      }
    }
    const pending = position.expenses.filter(row => row.status === "requested");
    if (pending.length) panel.append(el("h3", "", "Funding requests"), ...pending.map(row => expenseDecisionCard(row, refresh)));
    if (position.expenses.length) {
      const history = el("details", "", el("summary", "", "Expenses by service and agent"),
        ...position.expenses.map(row => identified(card(el("h3", "", row.service), meta(`${row.agent} · ${row.scope}`),
          meta(row.purpose), status(row.reversedAt ? "Refund recorded" : row.status, row.status === "settled" ? "success" : "neutral"),
          row.reversedAt ? meta(`Full refund recorded ${new Date(row.reversedAt).toLocaleString()}`) : null,
          inline(grow("Amount"), row.currency === "AUD" ? audNumber(row.amountCents) : `USD ${(row.amountCents / 100).toFixed(2)}`),
          row.status === "reserved" ? manualTransfer(row, refresh) : null,
          row.status === "reserved" ? evidenceForm("Record verified payment", [["evidence", "Statement transaction identifier", "text"]],
            "Record payment evidence", values => post({ action: "settle", id: row.id, evidence: values.evidence, verified: true }), refresh) : null,
          row.status === "reserved" && !row.awaitingStatement ? releaseReservation(row.id, refresh) : null,
          row.status === "settled" && !row.reversedAt ? evidenceForm("Record a full verified refund", [
            ["date", "Date refund received", "date"], ["evidence", "Refund statement transaction identifier", "text"],
          ], "Record full refund", values => post({ action: "reverse-expense", id: row.id,
            amountCents: row.amountCents, currency: row.currency, at: values.date === new Date(row.settledAt).toISOString().slice(0, 10) ? row.settledAt : Date.parse(values.date),
            evidence: values.evidence, verified: true }), refresh) : null), `expense-${row.id}`)));
      history.open = location.hash.startsWith("#expense-");
      panel.append(history);
    }
    if (position.payouts?.length) {
      panel.append(el("details", "", el("summary", "", "Verified Owner payouts"),
        ...position.payouts.map(payout => card(moneyRow("Received", payout.amountCents),
          meta(new Date(payout.at).toLocaleDateString())))));
    }
    if (position.payoutHistory?.length) {
      const names = { debit: "Business debit", credit: "Owner receipt", return: "Owner return",
        recovered: "Recovered to business", fee: "Payout fee" };
      const history = el("details", "", el("summary", "", "Payout statement history"),
        ...position.payoutHistory.map(row => identified(card(moneyRow(names[row.kind] ?? row.kind, row.amountCents),
          meta(new Date(row.at).toLocaleString()), meta(`Statement ${row.statementId.slice(0, 12)}`)), `payout-${row.statementId}`)));
      history.id = "payout-history";
      history.open = location.hash.startsWith("#payout-");
      panel.append(history);
    }
    panel.append(meta("Independent business and receiving statements are required to confirm an Owner payout."));
    return panel;
  } catch {
    return card(el("h2", "", "Operating funds and payouts"), status("Financial evidence unavailable", "attention"));
  }
}
