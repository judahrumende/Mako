import type { AgentConfig } from "../local-config.js";

type Stage = {
  icon: "search" | "terms" | "payment" | "report" | "chart";
  title: string;
  detail: string;
};

function stage(icon: Stage["icon"], title: string, detail: string): Stage {
  return { icon, title, detail };
}

const settle = stage("payment", "Payment settles", "The owner verifies payment or a funded milestone before work starts.");
const margin = stage("chart", "Check margins", "Compare collected payments with refunds, support and delivery costs.");
const scope = stage("terms", "Agree on scope", "The buyer and owner agree on the result, price and acceptance criteria.");

// Match only the saved playbook heading, never a later definition with the same method and plan numbers.
const plans = [
  {
    method: 1, name: "Agent-ready subscription tool", label: "Subscription tools",
    variants: [
      ["Sell a validated export before building",
        stage("search", "Find a need", "Identify a buyer who needs a specific data export."),
        stage("terms", "Offer an export", "The owner sets a price and refund terms for one export."),
        stage("report", "Test a sample", "Check a redacted export before building the tool.")],
      ["Deliver one paid design-partner integration", scope, settle,
        stage("report", "Test integration", "Verify the read-only integration against the buyer’s acceptance test before handoff.")],
      ["Scale a requested interface after renewal",
        stage("payment", "Verify renewals", "Check paid renewals and repeated use of the interface."), margin,
        stage("terms", "Review expansion", "Propose an expansion only if more customers need the same interface.")],
    ],
  },
  {
    method: 2, name: "Paid app or SaaS", label: "Paid software",
    variants: [
      ["Test a single buyer task before product build",
        stage("search", "Find a task", "Identify a costly task that one feature could solve."),
        stage("terms", "Test demand", "Check whether a buyer would pay for that result."),
        stage("report", "Try a sample", "Test a small prototype before committing to a full app.")],
      ["Run a paid single-feature pilot", scope, settle,
        stage("report", "Run the pilot", "Test one paid feature and prepare the result for buyer review.")],
      ["Expand after a customer pays twice",
        stage("payment", "Repeat payment", "Verify that a customer paid twice and still uses the app."), margin,
        stage("chart", "Review growth", "Weigh renewal objections and support costs before expanding.")],
    ],
  },
  {
    method: 3, name: "Usage credits or API calls", label: "Usage credits",
    variants: [
      ["Pre-sell one measured output batch",
        stage("search", "Define a batch", "Choose a measurable quantity of output a buyer needs."),
        stage("terms", "Price the batch", "Set a price that accounts for failed requests and refunds."),
        stage("report", "Test output", "Check a sample against the buyer’s requirements before a presale.")],
      ["Meter and reconcile a paid batch", scope, settle,
        stage("report", "Verify the batch", "Count successful outputs once and reconcile retries before delivery.")],
      ["Offer larger credits after cost distribution is known",
        stage("payment", "Check usage", "Compare paid credits with actual use. Unused credits are not profit."), margin,
        stage("terms", "Size the offer", "Allow for unusually expensive requests before offering a larger pack.")],
    ],
  },
  {
    method: 4, name: "Managed hosting", label: "Managed hosting",
    variants: [["Prepay one bounded role and cap support hours.", scope,
      stage("payment", "Prepaid setup", "The buyer prepays for setup and signs a service period."),
      stage("report", "Hosting access", "The agreement limits access to one role and caps support hours.")]],
  },
  {
    method: 5, name: "Skills, templates, and marketplace", label: "Template installations",
    variants: [["Check license and replay a pinned template locally.",
      stage("search", "Check rights", "Confirm the template license allows the intended use."),
      stage("report", "Test locally", "Replay the approved version with compatible tools."),
      stage("terms", "Offer installation", "The buyer accepts one installation under the agreed terms.")]],
  },
  {
    method: 6, name: "Managed SEO and local services", label: "Local SEO",
    variants: [["Review a dated baseline and offer a fixed-scope service.",
      stage("search", "Set a baseline", "Record the customer’s current search visibility."),
      stage("payment", "Prepaid service", "The buyer prepays for a defined service and agrees on measures."),
      stage("chart", "Measure change", "Compare results with the baseline without promising rankings.")]],
  },
  {
    method: 7, name: "Agent setup and custom implementations", label: "Agent setup",
    variants: [["Scope a fixture-backed implementation with a funded milestone.", scope, settle,
      stage("report", "Test setup", "Check the implementation against the agreed example before handoff.")]],
  },
  {
    method: 8, name: "Guides, books, and training", label: "Training materials",
    variants: [["Test a sample lesson and count verified preorders.",
      stage("report", "Sample lesson", "Test one lesson with the intended audience."),
      stage("payment", "Count preorders", "Verify orders before committing to production."),
      stage("chart", "Review costs", "Proceed only if preorders cover production and possible refunds.")]],
  },
  {
    method: 9, name: "Research, audits, and intelligence", label: "Paid reports",
    variants: [["Use the existing paid report path with approved matching inputs.",
      stage("terms", "Buyer accepts", "Confirm the requested report and matching, approved inputs."), settle,
      stage("report", "Report delivery", "Independently check the report before the owner approves delivery.")]],
  },
  {
    method: 10, name: "Online stores", label: "Online retail",
    variants: [["Cost a small batch including returns, shipping, and acquisition.",
      stage("search", "Cost a batch", "Include shipping, returns and the cost of finding buyers."),
      stage("payment", "Verify preorders", "Check the orders and fulfillment terms."),
      stage("terms", "Review inventory", "The owner must approve any stock purchase.")]],
  },
  {
    method: 11, name: "Sponsorships and listings", label: "Sponsored placements",
    variants: [["Price a defined placement using verified audience figures.",
      stage("search", "Verify reach", "Check audience figures before pricing a placement."),
      stage("terms", "Agree on terms", "Specify the placement and remedy for a missed commitment."),
      stage("payment", "Prepaid placement", "The sponsor prepays. Publication requires owner approval.")]],
  },
  {
    method: 12, name: "Leads and referral fees", label: "Referral fees",
    variants: [["Use an opted-in referral and signed attribution terms.",
      stage("terms", "Agree on credit", "The payer signs terms for attributing referrals."),
      stage("search", "Qualify referral", "Only consider people who opted in."),
      stage("payment", "Check the fee", "Verify the payer accepted the lead before claiming a commission.")]],
  },
  {
    method: 13, name: "Prizes", label: "Competition prizes",
    variants: [["Check eligibility, deadlines, rules, and rights before one capped entry.",
      stage("search", "Check eligibility", "Review the rules, rights and deadline."),
      stage("report", "Prepare entry", "The owner limits preparation time and approves submission."),
      stage("payment", "Collect prize", "Only a collected award counts as income.")]],
  },
  {
    method: 14, name: "Freelance and escrowed work", label: "Freelance services",
    variants: [["Verify the funded platform milestone and prepare only its agreed output.", scope, settle,
      stage("report", "Platform delivery", "Keep delivery on the contracted platform and within the funded milestone.")]],
  },
  {
    method: 15, name: "x402 paid endpoints", label: "Paid API",
    variants: [["Test payment verification and dedupe with local fixtures first.",
      stage("report", "Test requests", "Check payment verification and duplicate handling locally."),
      stage("terms", "Approve access", "The owner must approve the live payment integration."),
      stage("payment", "Paid requests", "Verify repeated settled requests from an external payer, not self-tests.")]],
  },
  {
    method: 16, name: "Trading research", label: "Trading research",
    variants: [["Prepare paper-only trading research with fees, slippage, and held-out periods.",
      stage("search", "Simulate trades", "Model fees and price differences without using live funds."),
      stage("chart", "Retest results", "Repeat the simulation on a separate period."),
      stage("report", "Report risk", "This is research only. Simulated gains are not revenue.")]],
  },
  {
    method: 17, name: "Grants, gifts, and token income", label: "Grants and gifts",
    variants: [["Check award terms and eligible costs before drafting a restricted budget.",
      stage("search", "Review terms", "Identify which costs qualify for funding."),
      stage("report", "Draft budget", "Limit the budget to eligible expenses."),
      stage("payment", "Verify funding", "The owner confirms the award or settled contribution. Paper gains are not sales.")]],
  },
] satisfies { method: number; name: string; label: string; variants: [string, Stage, Stage, Stage][] }[];

export function businessStory({ businessAssignment }: Pick<AgentConfig, "businessAssignment">) {
  if (!businessAssignment) return null;
  const { method, plan, procedure, revision } = businessAssignment;
  const model = plans.find(entry => entry.method === method);
  const variant = model?.variants[plan - 1];
  const heading = procedure.split("\n", 1)[0];
  const prices = [...procedure.matchAll(/^Approved (?:customer )?price: ((?:AUD|USD) \d{1,9}(?:\.\d{2})?)\.?$/gim)];
  const price = prices.length === 1 ? prices[0][1].toUpperCase() : null;
  if (revision === "2026-12-05.1" && model && variant &&
      heading === `Method ${method}: ${model.name}. Plan ${plan}: ${variant[0]}.`) {
    const [, ...steps] = variant;
    return { label: model.label, steps, price };
  }
  const saved = /^Method (\d+): (.{1,80})\. Plan (\d+): (.{1,120})\.$/u.exec(heading);
  if (!saved || Number(saved[1]) !== method || Number(saved[3]) !== plan) {
    return { label: "Unavailable", steps: [], price: null };
  }
  const label = saved[2].split(/\s+/).slice(0, 3).join(" ");
  const steps: Stage[] = [];
  for (const match of procedure.matchAll(/^(\d+)\. ([\w -]{1,48}): (.+?) Check: /gm)) {
    if (Number(match[1]) !== steps.length + 1) break;
    const title = match[2].replace(/[-_]/g, " ").replace(/^./, c => c.toUpperCase());
    const action = match[3];
    if (/[$€£¥]|\b(?:AUD|USD|dollars?|cents?)\b/i.test(action)) break;
    steps.push(stage("report", title, action));
  }
  if (!steps.length) steps.push(stage("terms", "Approved plan", saved[4]));
  return { label, steps, price };
}
