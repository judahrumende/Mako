import { button, el, link, primary } from "./workspace-ui.js";
import { table } from "./workspace-library.js";

function money(cents) {
  return "A$" + (cents / 100).toLocaleString("en-AU", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
}
function time(at) {
  return new Date(at).toLocaleString("en-AU", {
    dateStyle: "medium", timeStyle: "medium", timeZone: "Australia/Perth",
  }) + " AWST";
}

const pending = new WeakMap();
export function renderAllocation(container, operationId) {
  const previous = pending.get(container);
  previous?.abort();
  const controller = new AbortController();
  pending.set(container, controller);
  const path = "/api/chief/operations/" + encodeURIComponent(operationId);
  const region = el("section", "chief-allocation");
  region.setAttribute("aria-label", "Review budget allocation");
  const notice = el("p", "allocation-notice");
  notice.setAttribute("role", "status");
  notice.tabIndex = -1;
  const content = el("div", "allocation-body");
  const actions = el("div", "allocation-actions");
  region.append(notice, content, actions);
  container.replaceChildren(region);
  let busy = false;
  let expiry;
  controller.signal.addEventListener("abort", () => clearTimeout(expiry));

  async function request(action = "", data) {
    if (busy || controller.signal.aborted || !region.isConnected) return;
    busy = true;
    const focused = region.contains(document.activeElement);
    clearTimeout(expiry);
    region.setAttribute("aria-busy", "true");
    for (const item of actions.querySelectorAll("button")) item.disabled = true;
    const read = async () => {
      const response = await fetch(path, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    };
    let status;
    let warning;
    try {
      if (action) {
        try {
          const response = await fetch(path + "/" + action, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data), signal: controller.signal,
          });
          const result = await response.json();
          if (response.ok) status = result;
          else if (response.status < 500) warning = result.message;
        } catch { /* Recover by identity only. Never repeat a financial POST. */ }
      }
      status ??= await read();
    } catch (error) {
      status = { state: error.message === "403" ? "unavailable" : "unconfirmed" };
    } finally {
      busy = false;
      region.removeAttribute("aria-busy");
    }
    if (!region.isConnected || controller.signal.aborted) return;
    show(status, warning);
    if (focused && (document.activeElement === document.body || region.contains(document.activeElement))) {
      notice.focus({ preventScroll: true });
    }
  }

  function show(status, warning) {
    content.replaceChildren();
    actions.replaceChildren();
    const { state, revision: expectedRevision, receipt } = status;
    const amount = money(status.amountCents);
    notice.setAttribute("role", warning || state === "conflict" ? "alert" : "status");
    const check = button("Check status", () => request());
    const pay = link("Open Pay", "/pay");
    if (state === "completed" && receipt) {
      notice.textContent = amount + " allocated to the operating budget.";
      const details = el("details", "allocation-receipt", el("summary", "", "View receipt"),
        el("p", "", receipt.id), el("p", "", receipt.recipient + " · " + time(receipt.at)),
        el("p", "", "Wallet " + money(receipt.balance) + " · Budget " + money(receipt.seed)));
      content.append(el("p", "", "No bank transfer was initiated."), details);
      if (status.current) content.append(el("p", "", "Current wallet " + money(status.current.walletCents) +
        " · Operating budget " + money(status.current.budgetCents)));
      actions.append(pay);
      return;
    }
    if (state === "cancelled") {
      notice.textContent = "Allocation cancelled.";
      return;
    }
    if (state === "unavailable") {
      notice.textContent = "Review on your Mac. This allocation requires local Owner access.";
      return;
    }
    if (!["needs_approval", "review", "shortfall", "expired", "conflict"].includes(state)) {
      notice.textContent = "I couldn’t confirm whether the allocation completed. I haven’t repeated it.";
      actions.append(check, pay);
      return;
    }
    const refresh = label => button(label, () => request("preview", { expectedRevision }), "button");
    const cancel = button("Cancel", () => request("cancel", { expectedRevision, cancellationId: crypto.randomUUID() }));
    if (state === "needs_approval") {
      notice.textContent = warning || "Funding proposal · No changes made";
      content.append(el("p", "", "Move " + amount + " from your Owner wallet to the Chief’s operating budget."));
      actions.append(cancel, refresh("Review " + amount + " allocation"));
    } else if (state === "shortfall") {
      notice.textContent = money(status.shortfallCents) + " more is needed.";
      content.append(el("p", "", "Your Owner wallet has " + money(status.walletCents) + ". You requested " + amount +
        ". Review a smaller amount in a new message or open Pay."));
      actions.append(cancel, refresh("Refresh review"), pay);
    } else if (state === "expired" || state === "conflict") {
      notice.textContent = warning || (state === "expired" ? "Review expired. Check the latest figures." :
        "Your balance, recipient or permissions changed. Review the latest figures.");
      actions.append(cancel, refresh(state === "expired" ? "Refresh review" : "Review updated allocation"));
    } else {
      notice.textContent = "Allocate " + amount + " to " + status.recipientName;
      const { before, after } = status;
      content.append(table(["Account", "Before", "After"], [
        ["Owner wallet", money(before.walletCents), money(after.walletCents)],
        ["Operating budget", money(before.budgetCents), money(after.budgetCents)],
      ], "Balance before and after", { rowHeaders: true }),
      el("p", "", "Protected reserve stays at " + money(status.reserveCents) + ". Purchase and model permissions stay the same."),
      el("p", "", "No bank transfer will be initiated."), el("p", "", "Expires " + time(status.expiresAt)));
      actions.append(cancel, refresh("Refresh review"));
      if (status.canConfirm && Date.now() < status.expiresAt) {
        const confirm = button("Allocate " + amount, event => {
          if (!event.isTrusted || !navigator.onLine || Date.now() >= status.expiresAt) return void request();
          void request("confirm", { expectedRevision, previewId: status.previewId, approvalId: crypto.randomUUID() });
        }, primary);
        actions.append(confirm);
        expiry = setTimeout(() => {
          confirm.disabled = true;
          if (region.isConnected) show({ ...status, state: "expired" });
        }, status.expiresAt - Date.now());
      } else {
        content.append(el("p", "", warning || "Confirmation unavailable. Check local access and refresh the review."));
      }
    }
  }
  // Even a restored, dated review must resolve against the live operation before it can show a control.
  notice.textContent = "Checking the current proposal…";
  void request();
}
