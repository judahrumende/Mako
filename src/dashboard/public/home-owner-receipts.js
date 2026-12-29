import { el, aud, get } from "./workspace-ui.js";
import { meta } from "./workspace-library.js";

const when = value => {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(at)) return "Date unavailable";
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Perth", day: "numeric", month: "short", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  }).format(at) + " Perth";
};

const reference = value => typeof value === "string" && /^[a-f0-9]{24}$/.test(value) ? value.slice(0, 8) : "unavailable";
const heldReasonText = {
  "owner-record-identity-invalid": "Owner receipt identity could not be verified.",
  "owner-confirmed-amount-does-not-match-linked-deposit": "Owner-confirmed amount does not match its linked deposit.",
  "owner-confirmation-time-unverifiable": "Owner confirmation time could not be verified.",
  "bank-deposit-time-follows-recording-time": "Linked deposit time is later than its recorded time.",
  "owner-confirmation-predates-linked-bank-confirmation": "Owner confirmation predates the linked bank record.",
  "linked-bank-deposit-does-not-match-owner-record": "Linked bank deposit details do not match the Owner record.",
  "linked-bank-reversal-time-unverifiable": "Linked bank reversal time could not be verified.",
  "accepted-order-proof-unavailable": "Accepted order evidence is unavailable.",
  "accepted-order-time-unverifiable": "Accepted order time could not be verified.",
  "owner-confirmation-predates-accepted-order": "Owner confirmation predates the accepted order record.",
  "owner-confirmations-exceed-linked-deposit": "Owner confirmations exceed the amount in a linked deposit.",
  "linked-deposit-has-held-owner-confirmation": "Other Owner records for this deposit need review.",
};
const coverageReasonText = {
  "complete-owner-payout-coverage-not-attested": "Complete Owner payout coverage has not been attested.",
  "card-owner-payout-source-unavailable": "Card payout evidence is not available in this source.",
  "owner-payout-correction-history-not-recorded": "Original and corrected Owner payout reports are not retained here.",
  "owner-payout-effective-time-not-separate-from-confirmation": "The Owner confirmation time is recorded; a separate payout effective time is not.",
  "bank-reversal-effective-and-recorded-time-not-separated": "The linked bank reversal has one timestamp, not separate effective and recorded times.",
};

function receiptItem(item) {
  const reversal = item.status === "linked-deposit-reversed";
  const details = el("details", "home-owner-receipt");
  const summary = el("summary", "", el("strong", "", aud(item.cents)),
    el("span", "", reversal ? "Linked bank deposit reversed" : "Owner confirmation verified"));
  details.append(summary,
    el("p", "", "Owner confirmation recorded " + when(item.ownerConfirmedAt)),
    el("p", "", "Linked bank deposit recorded " + when(item.bankDepositAt)),
    reversal ? el("p", "", "Linked bank deposit reversal recorded " + when(item.bankReversalAt)) : null,
    el("p", "ws-meta", `Source refs · Owner ${reference(item.sourceRefs?.ownerConfirmation)} · Deposit ${reference(item.sourceRefs?.bankDeposit)}`));
  return details;
}

export function createOwnerReceiptPanel({ businessView = false } = {}) {
  const section = el("section", "owner-home-panel home-owner-receipts");
  section.hidden = businessView;
  const heading = el("h2", "", "Received by you");
  const body = el("div", "owner-home-panel-body", meta("Checking Owner-confirmed receipt records…"));
  section.append(el("div", "owner-home-panel-head", heading), body);

  let cursor = null;
  let pageRevision = null;
  let loading = false;
  let lastReadAt = 0;

  function render(data, append = false) {
    if (!data || data.state === "unavailable") {
      cursor = null;
      pageRevision = null;
      body.replaceChildren(el("p", "", "We couldn't verify Owner receipt records."),
        meta("No complete payout total or empty-period claim is available."));
      return;
    }
    if (!Array.isArray(data.receipts) || typeof data.revision !== "string") {
      body.replaceChildren(el("p", "", "We couldn't verify Owner receipt records."));
      return;
    }
    const previous = append ? [...body.querySelectorAll("details.home-owner-receipt")] : [];
    const items = [...previous, ...data.receipts.map(receiptItem)];
    const status = el("p", "", "Complete payout total unavailable. Showing individually verified Owner confirmations only.");
    const reasons = el("ul", "ws-meta", ...[...new Set([...(data.reasons ?? []), "customer-settlement-not-owner-payout"])]
      .map(reason => coverageReasonText[reason] ?? (reason === "customer-settlement-not-owner-payout"
        ? "Customer deposits and settlement totals are not counted as Owner payouts." : null))
      .filter(Boolean).map(reason => el("li", "", reason)));
    const held = data.heldCount > 0 ? el("p", "ws-meta", `${data.heldCount} Owner record${data.heldCount === 1 ? "" : "s"} need evidence review and are hidden.`) : null;
    const heldReasons = Array.isArray(data.heldReasons)
      ? data.heldReasons.map(reason => heldReasonText[reason]).filter(Boolean) : [];
    const heldDetail = heldReasons.length ? el("ul", "ws-meta", ...heldReasons.map(reason => el("li", "", reason))) : null;
    const list = el("div", "home-owner-receipt-list", ...items);
    const empty = !items.length ? el("p", "", "No verified Owner confirmations are available to inspect. A complete empty payout period has not been established.") : null;
    const loadMore = data.nextCursor ? el("button", "button", "Load more records") : null;
    if (loadMore) {
      loadMore.type = "button";
      loadMore.addEventListener("click", () => void load(data.nextCursor, true));
    }
    body.replaceChildren(status, reasons, held, heldDetail, empty, list, loadMore);
    cursor = data.nextCursor;
    pageRevision = data.revision;
  }

  async function load(nextCursor = null, append = false, force = false) {
    if (loading || section.hidden) return;
    if (!append && !force && Date.now() - lastReadAt < 15_000) return;
    loading = true;
    try {
      const query = new URLSearchParams({ limit: "20" });
      if (nextCursor) query.set("cursor", nextCursor);
      const data = await get(`/api/commercial-operation/owner-receipts?${query}`);
      lastReadAt = Date.now();
      if (append && pageRevision && data.revision !== pageRevision) {
        cursor = null;
        pageRevision = null;
        body.replaceChildren(el("p", "", "Receipt records changed while this list was open. Refreshing from the first page."));
        loading = false;
        await load(null, false, true);
        return;
      }
      render(data, append);
    } catch {
      cursor = null;
      pageRevision = null;
      body.replaceChildren(el("p", "", "We couldn't verify Owner receipt records."),
        meta("Previously shown Owner records are no longer current."));
    } finally {
      loading = false;
    }
  }

  if (!businessView) {
    void load(null, false, true);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void load(null, false, true);
    });
  }
  return { node: section, refresh: () => load() };
}
