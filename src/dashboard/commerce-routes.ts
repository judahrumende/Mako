import { liveFeed } from "./live-feed.js";
import { salesService, salesDecisions } from "./sales-service.js";
import { businessWatchlist } from "../tracked-funds.js";
import { portfolioHistory } from "./portfolio-history.js";
import { agentIds, isAgentId } from "../fleet-paths.js";
import { growthService } from "../commerce/growth-service.js";
import { compareSupplierExports } from "../skills/supplier-export.js";
import type { checkoutSandbox } from "./checkout-sandbox.js";
import { localHost, localReadOrMutation, readJsonBody, sameLocalOrigin, sendJson, type RouteContext } from "./dashboard-http.js";
import { matchesOwnerReceiptSelection, ownerReceiptSelectionId } from "./owner-receipt-selection.js";

export async function commerceRoutes({ request, response, pathname, searchParams }: RouteContext, sandbox: ReturnType<typeof checkoutSandbox>): Promise<void | false> {
  if (pathname === "/api/doop/allocations" && request.method === "GET") {
    if (!localHost(request)) return sendJson(response, 403, {error:"Local access only."});
    try {
      const {localDoopStatus}=await import("../commerce/doop-allocation.js");
      return sendJson(response,200,localDoopStatus(Number(searchParams.get("offset")??0)));
    } catch { return sendJson(response,503,{error:"Private Doop allocation status is unavailable."}); }
  }
  if (pathname === "/api/rehearsal") {
    if (request.method !== "POST" || !sameLocalOrigin(request)) return sendJson(response, 403, { error: "Local practice only." });
    try {
      const { rehearse } = await import("../commerce/rehearsal.js");
      return sendJson(response, 200, rehearse(await readJsonBody(request, 512)));
    } catch {
      return sendJson(response, 400, { error: "Unable to replay this practice order. Restart the rehearsal." });
    }
  }
  if (pathname === "/api/pay-wallet") {
    if (!localReadOrMutation(request) || !["GET","POST"].includes(request.method ?? "")) return sendJson(response, 403, {error:"Local access only."});
    try {
      const { walletOverview, walletReceipt, updateWallet } = await import("./pay-wallet.js");
      if (request.method === "GET") {
        const id = searchParams.get("receiptId");
        if (id === null) return sendJson(response, 200, walletOverview());
        const receipt = walletReceipt(id);
        return receipt ? sendJson(response, 200, { receipt }) : sendJson(response, 404, { error: "Receipt not found." });
      }
      const body = await readJsonBody(request, 2048);
      if (!body || typeof body !== "object" || Array.isArray(body)) return sendJson(response, 400, {error:"Invalid transfer."});
      const fields = body as Record<string, unknown>;
      if (["setup-card", "fund-card", "check-card"].includes(String(fields.kind))) {
        const { checkout } = await import("./pay-hosted.js");
        return sendJson(response, 200, await checkout(fields, "http://" + request.headers.host));
      }
      return sendJson(response, 200, updateWallet(fields));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const known = /^(Enter |Check |Add funds |Balance changed|That deposit|Confirm |Review |This reference)/.test(message);
      return sendJson(response, known ? 400 : 503, { error: known ? message : "Wallet unavailable. Check your receipts before retrying." });
    }
  }
  if (pathname === "/api/live/feed" && request.method === "GET") {
    if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
    try { return sendJson(response, 200, liveFeed(searchParams.get("agent"))); }
    catch { return sendJson(response, 503, { error: "Activity feed unavailable." }); }
  }
  if (pathname === "/api/growth" && (request.method === "GET" || request.method === "POST")) {
    if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Open Finance on this computer." });
    try {
      return sendJson(response, 200, growthService(request.method === "POST" ? await readJsonBody(request, 1_100_000) : undefined));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Choose|Enter|Confirm|Use|This|The|Two|Explicit|Pilot|Old file|New file)/.test(message)
        ? message : "Could not complete the growth action. Review the saved records." });
    }
  }
  if (pathname === "/api/sales/attention" && request.method === "GET") {
    if (!localHost(request)) return sendJson(response, 403, { error: "Local access only." });
    try { return sendJson(response, 200, salesDecisions()); }
    catch { return sendJson(response, 503, { error: "Could not check sales decisions." }); }
  }
  if (pathname === "/api/sales" && (request.method === "GET" || request.method === "POST")) {
    if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Open Sales on this computer." });
    try {
      return sendJson(response, 200, await salesService(request.method === "POST"
        ? await readJsonBody(request, 1_100_000) : undefined, `http://${request.headers.host}`, searchParams));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Enter|Use|Choose|Confirm|Check|Lead|This|Keep|Review|Wait|Approve|Connect|The|Message|A sales|Could not|Open|Invalid|Old file|New file|Gmail)/.test(message)
        ? message : "Could not complete the sales action. Check its saved state before retrying." });
    }
  }
  if (pathname === "/api/onlinepay" && (request.method === "GET" || request.method === "POST")) {
    if (!localReadOrMutation(request)) {
      return sendJson(response, 403, { error: "Open the dashboard on this computer to manage OnlinePay." });
    }
    try {
      const { onlinePay } = await import("./onlinepay.js");
      return sendJson(response, 200, await onlinePay(request.method === "POST" ? await readJsonBody(request) : undefined));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Enter|Choose|Connect|Keep|Live|OnlinePay|This invoice|Check the unconfirmed)/.test(message)
        ? message : "Could not complete the OnlinePay action. Check the current state before retrying." });
    }
  }
  if (pathname === "/api/sandbox-checkout" && request.method === "POST") {
    if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Open practice checkout on this computer." });
    try {
      return sendJson(response, 200, sandbox.run(await readJsonBody(request, 1_100_000)));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Choose|Open|This|Too many|Old file|New file|The audit|The order|Restart)/.test(message)
        ? message : "Practice checkout did not finish. Check the files or restart the sample." });
    }
  }
  if (pathname === "/api/usd-revenue-goals" && (request.method === "GET" || request.method === "POST")) {
    if (!localReadOrMutation(request)) {
      return sendJson(response, 403, { error: "Open the local dashboard to manage USD goals." });
    }
    try {
      const { startUsdRevenueGoals, usdRevenueGoals } = await import("../strict-revenue.js");
      if (request.method === "POST") {
        const input = await readJsonBody(request);
        if (!input || typeof input !== "object" || !("confirmStart" in input) || input.confirmStart !== true) {
          return sendJson(response, 400, { error: "Confirm the launch before starting the locked deadlines." });
        }
        startUsdRevenueGoals();
      }
      return sendJson(response, 200, usdRevenueGoals());
    } catch {
      return sendJson(response, 503, { error: "USD goal records could not be checked. Reload before continuing." });
    }
  }
  if (pathname === "/api/work/sample" && request.method === "GET") {
    return sendJson(response, 200, compareSupplierExports(
      "sku,unit_price\nABC-1,10.00\nRETIRED,4.00",
      "sku,unit_price\nABC-1,12.50\nNEW,9.00",
    ));
  }
  if (pathname === "/api/work" && (request.method === "GET" || request.method === "POST")) {
    if (!localReadOrMutation(request)) {
      return sendJson(response, 403, { error: "Open Work on this computer to manage orders." });
    }
    try {
      const { commercialWork } = await import("./commercial-work.js");
      return sendJson(response, 200, commercialWork(request.method === "POST" ? await readJsonBody(request, 1_100_000) : undefined));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Provide|Choose|Send|Use|Invalid|Old file|New file|Confirm|Record|Report|This|The|Payment|Only|Refund|Reversals|Duplicate|Link|A repeat|A milestone|Delivery|Audit|Setup|Unknown|Commercial pilot order|Entry|Prepare|Open)/.test(message)
        ? message : "The work action did not finish. Open the order to check its status before retrying." });
    }
  }
  const payments = /^\/api\/payments(?:\/([a-z][a-z0-9-]{0,31}))?$/.exec(pathname);
  if (payments && (request.method === "GET" || request.method === "POST")) {
    if (!localReadOrMutation(request)) {
      return sendJson(response, 403, { error: "Open the dashboard on this computer to manage payments." });
    }
    try {
      const { manualPayments } = await import("./manual-payments.js");
      const result = await manualPayments(payments[1] ?? null, request.method === "POST" ? await readJsonBody(request) : undefined);
      return sendJson(response, 200, result ?? { saved: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Enter|Fill|Check|Choose|That|This|The|Supply|Unknown report|Report order)/.test(message)
        ? message : "Could not complete the payment action. Check the current state before retrying." });
    }
  }
  if ((pathname === "/api/tracked-funds" || pathname === "/api/live/watchlist") && request.method === "GET") {
    if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
    const now = Date.now();
    const from = Number(searchParams.get("from") ?? now - 86_400_000);
    const agentId = searchParams.get("agent");
    if (!Number.isSafeInteger(from) || from < 0 || from > now ||
        (agentId !== null && (!isAgentId(agentId) || agentId === "chief-of-staff"))) {
      return sendJson(response, 400, { error: "Choose a valid period and Business." });
    }
    try {
      if (agentId !== null && !agentIds().includes(agentId)) return sendJson(response, 404, { error: "Business unavailable." });
      if (pathname === "/api/live/watchlist") return sendJson(response, 200, businessWatchlist({ from, now }));
      return sendJson(response, 200, portfolioHistory({ from, now, agentId }));
    } catch { return sendJson(response, 503, { error: "Financial history unavailable." }); }
  }
  if (pathname === "/api/finance-receipts-trend" && request.method === "GET") {
    const days = searchParams.get("days");
    if (days !== "7" && days !== "30") return sendJson(response, 400, { error: "Choose 7 or 30 days." });
    const dayMs = 86_400_000;
    const end = Math.floor(Date.now() / dayMs) + 1;
    const start = end - Number(days);
    try {
      const { readFinanceRecords } = await import("../manual-finance.js");
      const rows = readFinanceRecords(finance => finance.receiptTrend(start, end)) ?? [];
      const byDay = new Map(rows.map(row => [row.day, row.cents]));
      const points = Array.from({ length: Number(days) }, (_, index) => {
        const day = start + index;
        return { date: day * dayMs, cents: byDay.get(day) ?? 0 };
      });
      return sendJson(response, 200, { points });
    } catch {
      return sendJson(response, 503, { error: "Couldn’t load confirmed receipts." });
    }
  }
  if (pathname === "/api/finance-calendar" && request.method === "GET") {
    const start = Number(searchParams.get("start"));
    const end = Number(searchParams.get("end"));
    if (start <= 0 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        end <= start || end >= 8_640_000_000_000_000 || end - start > 35 * 86_400_000) {
      return sendJson(response, 400, { error: "Choose a valid calendar month." });
    }
    try {
      const { readFinanceRecords } = await import("../manual-finance.js");
      const rows = readFinanceRecords(finance => finance.calendar(start, end)) ?? [];
      return sendJson(response, 200, { records: rows.slice(0, 300).map(({ reference, ...row }) => ({
        ...row,
        ...(row.kind === "deposit" && reference ? { selectionId: ownerReceiptSelectionId(row.agent, reference) } : {}),
      })), more: rows.length > 300 });
    } catch {
      return sendJson(response, 503, { error: "Couldn’t check finance calendar records." });
    }
  }
  const ownerReceiptMatch = pathname.match(/^\/api\/owner-receipts\/([A-Za-z0-9_-]{43})$/);
  if (ownerReceiptMatch && request.method === "GET") {
    if (!localReadOrMutation(request) || (request.headers.origin && !sameLocalOrigin(request))) {
      return sendJson(response, 403, { error: "Local access only." });
    }
    try {
      const { readFinanceRecords } = await import("../manual-finance.js");
      const selectionId = ownerReceiptMatch[1];
      const receipt = readFinanceRecords(finance => agentIds().flatMap(agent =>
        finance.receipts(agent).filter(item => matchesOwnerReceiptSelection(selectionId, agent, item.reference)))[0]) ?? null;
      if (!receipt) return sendJson(response, 404, { error: "Receipt unavailable." });
      return sendJson(response, 200, {
        amountCents: receipt.amountCents,
        receivedAt: receipt.receivedAt,
        confirmedAt: receipt.confirmedAt,
        status: "Verified",
      });
    } catch {
      return sendJson(response, 503, { error: "Receipt unavailable." });
    }
  }
  if (pathname === "/api/purchase-notifications" && request.method === "GET") {
    if (!localHost(request)) return sendJson(response, 403, { error: "Local access only." });
    try {
      const { readFinanceRecords } = await import("../manual-finance.js");
      const pending = readFinanceRecords(finance => finance.purchases().filter(request => request.status === "pending")
        .map(({ id, agent, merchant, amountCents, createdAt, reason }) => ({ id, agent, merchant, amountCents, createdAt, reason, currency: "AUD",
          href: `/agents?agent=${encodeURIComponent(agent)}#money` }))) ?? [];
      return sendJson(response, 200, { pending });
    } catch {
      return sendJson(response, 503, { error: "Purchase notifications are unavailable." });
    }
  }
  if (pathname === "/api/revenue-goals" && (request.method === "GET" || request.method === "POST")) {
    if (request.method === "POST" && !sameLocalOrigin(request)) {
      return sendJson(response, 403, { error: "Request origin was rejected." });
    }
    try {
      const { getRevenueGoals, saveRevenueTargets } = await import("./revenue-goals.js");
      if (request.method === "POST") {
        const value = await readJsonBody(request);
        try {
          saveRevenueTargets(value);
        } catch (error) {
          if (error instanceof Error && /^(Enter |Each target )/.test(error.message)) {
            return sendJson(response, 400, { error: error.message });
          }
          throw error;
        }
        return sendJson(response, 200, { saved: true });
      }
      return sendJson(response, 200, getRevenueGoals());
    } catch {
      return sendJson(response, 503, { error: "Revenue goals are unavailable. Try again." });
    }
  }
  return false;
}
