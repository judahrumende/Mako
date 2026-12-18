import { practicePortfolio } from "./practice-portfolio.js";
import { practiceOrder } from "./practice-order.js";
import { ownerClock } from "./owner-clock.js";

// A disposable timeline. Browser state contains action names only. It cannot
// supply prices, bank evidence, recipients, credentials or a live launch date.
export function rehearse(input: unknown) {
  if (!Array.isArray(input) || input.some(event => typeof event !== "string")) throw new Error("Invalid history");
  const review = input.at(-1) === "review";
  const order = practiceOrder(review ? input.slice(0, -1) : input);
  if (review && !["payout", "reverse"].includes(order.stage)) throw new Error("Finish the sample first");
  const portfolio = practicePortfolio();
  const launch = Date.UTC(2020, 0, 1);
  const day = 86_400_000;
  const now = review ? launch + 7 * day + 1 : launch + (input.includes("payout") ? day : 0) + (input.includes("reverse") ? day : 0);
  const clock = ownerClock(input.length ? launch : null, now, order.payoutCents ? [
    { id: "SAMPLE-OWNER-001", cents: order.payoutCents, at: launch + day },
  ] : []);
  return { practice: true, portfolio, order, clock, now, review };
}
