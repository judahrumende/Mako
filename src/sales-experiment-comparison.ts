export const salesExperimentComparison = [
  {
    id: "supplier-audit",
    name: "Supplier price audit",
    buyer: "Distributors receiving frequent supplier price changes; target segment only, no buyer contacted.",
    decision: "selected",
    evidence: [
      {
        label: "Owner decision in Mako #60",
        url: "https://github.com/judahrumende/Mako/issues/60",
      },
      {
        label: "Oracle documents saved-search CSV exports",
        url: "https://www.netsuite.com/portal/resource/articles/business-strategy/saved-search.shtml",
      },
      {
        label: "Oracle documents vendor price-list fields and schedules",
        url: "https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N2368077.html",
      },
      {
        label: "Current service compares two approved supplier exports",
        url: "/work?view=sales",
      },
    ],
    rationale: "Narrowest currently supported deliverable with a checkable two-file result. AUD 299 is a price hypothesis; reachable demand and time to settled profit are unknown.",
  },
  {
    id: "procurement-automation",
    name: "Procurement automation",
    buyer: "No specific reachable buyer evidenced.",
    decision: "not-selected",
    evidence: [
      {
        label: "Pricefx describes a broader supplier-cost workflow",
        url: "https://knowledge.pricefx.com/technical-delivery-roles/sa-knowledge-base-home/prescriptive-solution-design/role-of-industry-catalog/supported-industries/distribution/distribution-use-case-catalog/distribution-price-setting/distribution-supplier-cost-management",
      },
    ],
    rationale: "The source establishes an existing workflow category, not demand for this product. Broader integration and delivery are not supported by the current two-export service, so a route to settled profit is less evidenced.",
  },
  {
    id: "repeatable-data-processing",
    name: "Repeatable business data processing",
    buyer: "No specific buyer or task evidenced.",
    decision: "not-selected",
    evidence: [
      {
        label: "Oracle documents saved-search CSV exports",
        url: "https://www.netsuite.com/portal/resource/articles/business-strategy/saved-search.shtml",
      },
      {
        label: "Current comparison is limited to supplier-price exceptions",
        url: "/work?view=sales",
      },
    ],
    rationale: "CSV availability establishes a possible input route, not a defined buyer outcome. No broader supported scope, reachable buyer, budget, deadline, or paid demand is evidenced.",
  },
] as const;
