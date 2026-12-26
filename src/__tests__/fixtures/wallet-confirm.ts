import { allocateReviewedWallet } from "../../dashboard/pay-wallet.js";
import type { reviewedAllocation } from "./wallet-review.js";

if (!process.send || process.env.ARCHIPELAGO_ALLOW_PAID !== "0" || !process.env.ARCHIPELAGO_HOME?.includes("mako-wallet-")) {
  throw new Error("Run only through the disposable wallet fixture.");
}
process.once("message", (request: ReturnType<typeof reviewedAllocation> & { requestId: string }) => {
  Date.now = () => request.intent.confirmedAt;
  const result = allocateReviewedWallet(request.intent, () => request.authority);
  // Simulate a lost acknowledgement from the committing process. Only the retry can answer.
  if (result.replayed) process.send!({ requestId: request.requestId, receipt: result.receipt });
  process.disconnect();
});
process.send("ready");
