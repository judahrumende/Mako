import { audNumber } from "./workspace-numbers.js";
import { button, el, get, link } from "./workspace-ui.js";
import { card, meta, row as inline, grow, status } from "./workspace-library.js";

async function decide(id, decision) {
  return get("/api/operating-expenses", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "decide", id, decision, confirm: true }) });
}

export function expenseDecisionCard(item, onChange) {
  const notice = el("p", "ws-meta");
  notice.setAttribute("role", "status");
  const controls = [];
  async function submit(decision) {
    for (const control of controls) control.disabled = true;
    try {
      const result = await decide(item.id, decision);
      if (result.status === "requested") {
        notice.textContent = "Approval recorded. Funds are still insufficient. Review the funding gap before retrying.";
      } else {
        notice.textContent = result.status === "reserved" ? "Funds reserved. Payment remains unverified." : "Request declined.";
      }
      await onChange?.();
    } catch (error) {
      notice.textContent = error?.message || "Couldn’t verify the decision. Reload before retrying.";
    } finally {
      for (const control of controls) control.disabled = false;
    }
  }
  controls.push(button(item.decision === "approved" ? "Check funding and reserve" : "Approve request", () => submit("approved")),
    button("Decline request", () => submit("declined")));
  let recurrence = null;
  if (Number.isFinite(item.dueAt) && item.dueAt > Date.now() && item.decision !== "approved") {
    const cadence = el("select", "", new Option("Monthly", "monthly"), new Option("Yearly", "yearly"));
    const consent = el("input", "");
    consent.type = "checkbox";
    const approve = button("Approve recurring request", async () => {
      approve.disabled = true;
      try {
        await get("/api/operating-expenses", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "recurring", id: item.id, cadence: cadence.value, confirm: true }) });
        await onChange?.();
      } catch (error) { notice.textContent = error.message; }
      finally { approve.disabled = !consent.checked; }
    });
    approve.disabled = true;
    consent.addEventListener("change", () => { approve.disabled = !consent.checked; });
    recurrence = el("details", "", el("summary", "", "Set up recurring requests"),
      el("label", "", "Renewal frequency", cadence),
      el("label", "", consent, " I approve future requests at this amount and cap, subject to current funding and permissions."), approve);
  }
  return card(el("h3", "", item.service), meta(item.purpose), meta(`${item.agent} · ${item.scope}`),
    Number.isFinite(item.dueAt) ? meta(`Due ${new Date(item.dueAt).toLocaleDateString()}`) : null,
    inline(grow("Total"), item.currency === "AUD" ? audNumber(item.amountCents) : `USD ${(item.amountCents / 100).toFixed(2)}`),
    inline(grow("Available"), audNumber(item.availableCents)),
    inline(grow("Funding gap"), audNumber(item.gapCents)),
    item.alternative ? meta(`Alternative · ${item.alternative}`) : null,
    meta("Declining holds only the work that depends on this expense. Approval alone does not add funds or make a payment."),
    inline(...controls), recurrence, notice);
}

export async function expenseRequests() {
  try {
    const position = await get("/api/operating-expenses");
    const pending = position?.expenses.filter(item => item.status === "requested") ?? [];
    if (!pending.length) return null;
    const body = el("section", "owner-home-panel", el("h2", "", "Operating funding requests"));
    async function refresh() {
      const next = await expenseRequests();
      if (next) body.replaceWith(next);
      else body.remove();
    }
    body.append(...pending.map(item => expenseDecisionCard(item, refresh)),
      link("Review Finance", "/finance"));
    return body;
  } catch {
    return card(status("Operating funding unavailable", "attention"), meta("Check Finance before approving an expense."));
  }
}
