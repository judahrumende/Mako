export type PlaybookStage = "discover" | "deliver" | "scale";

export interface BusinessPlaybook {
  method: number;
  plan: number;
  name: string;
  title: string;
  stage: PlaybookStage;
  sources: readonly { url: string; takeaway: string }[];
  steps: readonly { skill: string; action: string; check: string }[];
  cases: readonly { when: string; then: string }[];
}

const sources = {
  automaton: "https://github.com/Conway-Research/automaton/issues/335",
  yc: "https://www.ycombinator.com/library/Ip-how-to-get-your-first-customers",
  sba: "https://www.sba.gov/business-guide/plan-your-business/market-research-competitive-analysis",
  hermes: "https://hermes-agent.nousresearch.com/docs/user-guide/features/skills",
  costs: "https://agenticincometracker.com/costs/",
  records: "https://trustmrr.com/",
  postiz: "https://horizontal.one/cases/postiz-nevo-david-agentic-scheduler/",
  heyron: "https://horizontal.one/cases/heyron-openclaw-agent-picked-the-business/",
  creativeclaw: "https://trustmrr.com/startup/creativeclaw.md",
  oracle: "https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N2368077.html",
  mcp: "https://github.com/anthropics/skills/blob/6e83444ffacecd38b93d1be8381967de84a427f6/skills/mcp-builder/SKILL.md",
  stripe: "https://docs.stripe.com/checkout/fulfillment",
} as const;

const qualificationCases = [
  { when: "no named buyer, approved sample, or payment evidence", then: "Do local research only within the approved cap. Do not forecast a sale as committed." },
  { when: "buyer evidence is stale or conflicts with the offer", then: "Stop and ask the owner to refresh the evidence before estimating revenue." },
  { when: "buyer asks for outreach or a public post", then: "Draft it for owner review. Do not send or publish it." },
  { when: "fees, reviewer time, or provider charges are unknown", then: "Show the unknown and block any spend that depends on treating it as zero." },
] as const;

const fundedCases = [
  { when: "payment is pending, disputed, or cannot be checked", then: "Do not start paid fulfillment. Ask the owner to verify settlement in the authoritative account." },
  { when: "inputs do not match the approved schema or scope", then: "Quarantine the mismatched input and ask the owner for corrected data." },
  { when: "a retry could duplicate a charge or external action", then: "Check the original request and provider ledger first. Reconcile uncertainty before retrying." },
  { when: "actual model use reaches its allowance or cap, or has an unknown charge", then: "Stop the job, retain the output as a draft, and ask the owner to reconcile the charge." },
] as const;

const scaleCases = [
  { when: "a customer declines renewal or disputes the result", then: "Pause expansion. Record the objection and request owner review." },
  { when: "direct contribution is zero, negative, or unknown", then: "Do not scale. Reprice, narrow scope, or stop after owner review." },
  { when: "one customer requests a custom connector or wider access", then: "Treat it as a new funded scope. Never extend permissions from the playbook." },
  { when: "actual provider usage exceeds the estimate", then: "Use actual reconciled cost in the next forecast and reduce the next cap." },
] as const;

const step = (skill: string, action: string, check: string) => ({ skill, action, check });
const commonDiscover = [
  step("customer-research", "Name the buyer, costly task, existing alternative, decision owner, and next buying decision. Use supplied sources or owner-approved local data only.", "A named buyer, problem, evidence date, and next evidence test are recorded; otherwise stop."),
  step("pricing", "Ask the owner to approve one bounded offer, acceptance rule, refund rule, and discovery cap before preparing it.", "The price and ceiling are explicit. Never represent a quote or forecast as collected revenue."),
  step("cost-estimator", "Estimate model usage, other tools, fees, failed retries, review labor, support, and refunds as separate line items.", "Total exposure fits both the owner budget and the job's configured spend guard."),
  step("verification-before-completion", "Prepare a redacted local sample or checklist with a testable pass predicate.", "The artifact passes the agreed test and makes no unsupported customer or revenue claim."),
  step("analytics", "Record the evidence reference, date, scope, stop rule, and the next owner decision.", "A later worker can distinguish a result from an assumption without seeing private source files."),
];
const commonDeliver = [
  step("customer-research", "Reconfirm buyer, exact scope, approved inputs, price, due date, and acceptance criteria.", "All terms match the funded order. Pause on any mismatch."),
  step("billing", "Ask the owner to verify settled payment or funded milestone in the source account.", "No fulfillment starts on a draft invoice, test payment, or verbal promise."),
  step("workflow-execution", "Follow the pinned playbook using only the tools and files already available in this job.", "Do not claim an external action that no approved tool performed."),
  step("verification-before-completion", "Check every output against source inputs, agreed schema, and buyer acceptance criteria.", "Reject empty, incomplete, inconsistent, or untraceable output."),
  step("exploring-llm-costs", "Reconcile each model request, including failed calls and retries, and record human correction time.", "Unknown charge or exceeded cap stops work and triggers owner review."),
  step("reporting", "Prepare the exact deliverable and a short evidence, cost, and unresolved-items summary.", "Owner can verify the payment, output, and costs before delivery."),
];
const commonScale = [
  step("analytics", "Group paid accounts by first-payment month and count collected renewals, refunds, and accepted results.", "Owner funds, unpaid invoices, and test transactions do not count as sales."),
  step("modeling-revenue-metrics", "Compute per-customer contribution after actual model usage, data, delivery, fees, refunds, reviewer time, support, and rework.", "Keep unknown costs visible. Do not scale on gross receipts alone."),
  step("churn-prevention", "Ask the owner to review renewal objections and buyer-confirmed value before proposing expansion.", "One-time use or a projected renewal is not proof of recurring demand."),
  step("cost-estimator", "Set the next bounded cap from observed high-percentile delivery costs and a cash reserve.", "If the bound cannot be enforced or verified, propose no scale run."),
  step("verification-before-completion", "Replay a held-out case and compare accepted-output rate, correction time, and cost with the previous version.", "Keep the revision only if it improves a measured outcome without new critical errors."),
];

function detailed(method: number, plan: number, title: string, stage: PlaybookStage, source: string, takeaway: string): BusinessPlaybook {
  const base = stage === "discover" ? commonDiscover : stage === "deliver" ? commonDeliver : commonScale;
  return {
    method, plan, name: methodNames[method - 1]!, title, stage,
    sources: [
      { url: source, takeaway },
      { url: stage === "discover" ? sources.yc : stage === "deliver" ? sources.stripe : sources.costs,
        takeaway: stage === "discover" ? "Test a bounded offer with a real buyer before building." : stage === "deliver" ? "Make fulfillment retries and payment checks explicit." : "Measure costs and contribution instead of relying on gross revenue." },
      { url: sources.hermes, takeaway: "Hermes separates reusable procedures from private memory and allows staged review of proposed workflow changes." },
    ],
    steps: base,
    cases: stage === "discover" ? qualificationCases : stage === "deliver" ? fundedCases : scaleCases,
  };
}

const methodNames = [
  "Agent-ready subscription tool", "Paid app or SaaS", "Usage credits or API calls", "Managed hosting",
  "Skills, templates, and marketplace", "Managed SEO and local services", "Agent setup and custom implementations",
  "Guides, books, and training", "Research, audits, and intelligence", "Online stores", "Sponsorships and listings",
  "Leads and referral fees", "Prizes", "Freelance and escrowed work", "x402 paid endpoints", "Trading research",
  "Grants, gifts, and token income",
];

const plans: BusinessPlaybook[] = [
  detailed(1, 1, "Sell a validated export before building", "discover", sources.postiz, "Postiz's case had an existing product, open-source distribution, many integrations, and an agent-accessible CLI. These are advantages, not proof this business has its audience."),
  detailed(1, 2, "Deliver one paid design-partner integration", "deliver", sources.postiz, "Use a narrow read-only integration and a paid acceptance test before expanding product scope."),
  detailed(1, 3, "Scale a requested interface after renewal", "scale", sources.postiz, "Expand only after repeat use and paid renewal show that the same interface matters to more than one customer."),
  detailed(2, 1, "Test a single buyer task before product build", "discover", sources.yc, "Ask prospective buyers to commit to one bounded result; a prototype alone does not show willingness to pay."),
  detailed(2, 2, "Run a paid single-feature pilot", "deliver", sources.heyron, "Heyron's operator reported an initial offer failed, then a different offer attracted paid deposits after a TikTok generated demand. Copy the offer test, not its audience."),
  detailed(2, 3, "Expand after a customer pays twice", "scale", sources.costs, "Track activation, recurring use, refunds, support, and actual model costs by cohort."),
  detailed(3, 1, "Pre-sell one measured output batch", "discover", sources.creativeclaw, "CreativeClaw reported large one-month receipts with much lower recurring revenue. Upfront credit sales do not prove recurring usage or margin."),
  detailed(3, 2, "Meter and reconcile a paid batch", "deliver", sources.stripe, "Deduplicate fulfillments and reconcile actual settlement, successful output, retries, and refunds."),
  detailed(3, 3, "Offer larger credits after cost distribution is known", "scale", sources.costs, "Price for high-percentile actual cost and support. Unredeemed prepaid credits are not profit."),
];

const singlePlans = [
  ["Prepay one bounded role and cap support hours.", "paid setup, provisioned access, and a signed service period", "pause when support exceeds the cap"],
  ["Check license and replay a pinned template locally.", "license checked and buyer accepts one scoped installation", "stop on incompatible tools or unclear redistribution rights"],
  ["Review a dated baseline and offer a fixed-scope service.", "prepaid scope and buyer-approved measures", "do not promise search ranking or results beyond controllable work"],
  ["Scope a fixture-backed implementation with a funded milestone.", "funded milestone, estimate, and acceptance fixture", "stop on scope changes until funded"],
  ["Test a sample lesson and count verified preorders.", "preorders cover production and refund exposure", "do not produce the full course below the threshold"],
  ["Use the existing paid report path with approved matching inputs.", "settled order and exact independently checked report", "never bypass the existing payment and delivery authority"],
  ["Cost a small batch including returns, shipping, and acquisition.", "preorders and verified fulfillment terms", "no inventory order without owner approval"],
  ["Price a defined placement using verified audience figures.", "prepaid placement and written make-good terms", "do not publish or imply audience metrics without evidence"],
  ["Use an opted-in referral and signed attribution terms.", "signed payer terms and qualified lead acceptance", "no unsolicited outreach or unverified commission claims"],
  ["Check eligibility, deadlines, rules, and rights before one capped entry.", "owner-approved time cap and submission consent", "count only collected awards and stop when the cap is reached"],
  ["Verify the funded platform milestone and prepare only its agreed output.", "platform shows funded milestone and acceptance criteria", "do not deliver outside the contracted platform"],
  ["Test payment verification and dedupe with local fixtures first.", "one external payer and independently confirmed repeated settled requests", "no self-test receipts or live payment tool without owner-approved integration"],
  ["Prepare paper-only trading research with fees, slippage, and held-out periods.", "repeatable positive held-out simulation and explicit risk report", "never trade live funds or count simulated gains as revenue"],
  ["Check award terms and eligible costs before drafting a restricted budget.", "owner confirms an award or settled external contribution", "exclude owner funds and token paper value from sales"],
] as const;

for (let index = 0; index < singlePlans.length; index++) {
  const method = index + 4;
  const [action, check, stop] = singlePlans[index]!;
  plans.push({
    method, plan: 1, name: methodNames[method - 1]!, title: action, stage: "discover",
    sources: [
      { url: sources.automaton, takeaway: `Method ${method} needs auditable evidence of external payment and cost; an agent activity count is not revenue.` },
      { url: method === 14 ? "https://support.upwork.com/hc/en-us/articles/211063748-How-Fixed-Price-Payment-Protection-works-for-freelancers-on-Upwork" : sources.sba,
        takeaway: "Verify demand, scope, and the actual payment or eligibility mechanism before spending." },
    ],
    steps: [
      step("customer-research", action, check),
      step("cost-estimator", "Estimate model requests, retries, fees, external costs, refund exposure, and owner review time separately.", "Reject a plan with unknown material costs or unapproved exposure."),
      step("verification-before-completion", "Prepare a local draft or checklist for owner review. Use only tools already available to the worker.", `Stop when ${stop}.`),
    ],
    cases: [
      { when: "payment, eligibility, buyer permission, or license is unverified", then: "Stop before external work. Ask the owner to verify the authoritative record." },
      { when: "request requires sending, publishing, purchasing, trading, or installing a tool", then: "Prepare a draft only and request explicit owner action." },
      { when: "provider charge is unknown or budget is exhausted", then: "Stop retries and reconcile the charge before proceeding." },
    ],
  });
}

if (plans.length !== 23 || plans.filter(plan => plan.method <= 3).length !== 9) {
  throw new Error("Business playbook catalog is incomplete.");
}

export const BUSINESS_PLAYBOOKS: readonly BusinessPlaybook[] = plans;
