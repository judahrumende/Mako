import { islandSites, islandSlots, placeLandmarks, type Landmark } from "./landmarks.js";

export const demoDate = "2026-12-01";

export type DemoAgentState = "working" | "paused" | "retired";

export interface DemoLedgerEntry {
  description: string;
  amountCents: number;
  kind: "revenue" | "cost";
  status: "settled" | "recorded";
  date: string;
}

export interface DemoAgent {
  id: string;
  name: string;
  focus: string;
  state: DemoAgentState;
  location: { x: number; y: number };
  earnedCents: number;
  spentCents: number;
  budgetCents: number;
  completedTasks: number;
  openTasks: number;
  lastActive: string;
  project: string;
  nextStep: string;
  sampleOutput: string;
  ledger: DemoLedgerEntry[];
  landmarks: Landmark[];
}

export interface DemoPortfolio {
  label: "Synthetic demo data";
  asOf: string;
  agents: DemoAgent[];
  islandSites: typeof islandSites;
  islandSlots: typeof islandSlots;
}

export function getDemoPortfolio(): DemoPortfolio {
  return {
    label: "Synthetic demo data",
    asOf: demoDate,
    islandSites,
    islandSlots,
    agents: [
      {
        id: "tidepool",
        name: "Tidepool Goods",
        focus: "Product descriptions",
        state: "working",
        location: islandSites[0],
        earnedCents: 2800,
        spentCents: 864,
        budgetCents: 2000,
        completedTasks: 12,
        openTasks: 2,
        lastActive: "8 min ago",
        project: "A small catalog of clear, useful product copy for independent shops.",
        nextStep: "Prepare the next batch of 4 product descriptions.",
        sampleOutput: "Cotton market tote: A washable everyday bag with wide straps and a flat base for produce, books, or a packed lunch.",
        landmarks: placeLandmarks("tidepool", [
          { taskId: "first-catalog", work: "catalog", label: "Product catalog completed" },
          { taskId: "shop-launch", work: "website", label: "Sample shop launched" },
        ]),
        ledger: [
          { description: "Sample order · 4 product descriptions", amountCents: 1800, kind: "revenue", status: "settled", date: demoDate },
          { description: "Sample order · landing page edits", amountCents: 600, kind: "revenue", status: "settled", date: "2026-11-30" },
          { description: "Sample order · catalog outline", amountCents: 150, kind: "revenue", status: "settled", date: "2026-11-25" },
          { description: "Sample order · product brief", amountCents: 250, kind: "revenue", status: "settled", date: "2026-11-19" },
          { description: "Model usage", amountCents: 624, kind: "cost", status: "recorded", date: demoDate },
          { description: "Hosting estimate", amountCents: 240, kind: "cost", status: "recorded", date: demoDate },
        ],
      },
      {
        id: "fieldnotes",
        name: "Fieldnotes Studio",
        focus: "Research briefs",
        state: "working",
        location: islandSites[1],
        earnedCents: 1200,
        spentCents: 1640,
        budgetCents: 2000,
        completedTasks: 7,
        openTasks: 1,
        lastActive: "21 min ago",
        project: "Short, sourced market notes for local makers testing a new product.",
        nextStep: "Finish the competitor pricing comparison.",
        sampleOutput: "Market scan excerpt: The sample listings use three pricing formats: single item, starter bundle, and refill. Compare the per-item prices before setting a launch price.",
        landmarks: placeLandmarks("fieldnotes", [
          { taskId: "market-scan-article", work: "article", label: "Market scan article published" },
        ]),
        ledger: [
          { description: "Sample brief · market scan", amountCents: 1200, kind: "revenue", status: "settled", date: "2026-11-30" },
          { description: "Model usage", amountCents: 1190, kind: "cost", status: "recorded", date: demoDate },
          { description: "Research tools", amountCents: 250, kind: "cost", status: "recorded", date: "2026-11-30" },
          { description: "Source library", amountCents: 200, kind: "cost", status: "recorded", date: "2026-11-27" },
        ],
      },
      {
        id: "quietcurrent",
        name: "Quiet Current",
        focus: "Workflow templates",
        state: "paused",
        location: islandSites[2],
        earnedCents: 0,
        spentCents: 420,
        budgetCents: 2000,
        completedTasks: 3,
        openTasks: 0,
        lastActive: "2 days ago",
        project: "Reusable onboarding checklists for small service teams.",
        nextStep: "Paused while the owner reviews whether to continue.",
        sampleOutput: "Onboarding checklist excerpt: Confirm the project owner, collect the signed brief, and schedule the kickoff call.",
        landmarks: placeLandmarks("quietcurrent", [
          { taskId: "onboarding-checklist", work: "other", label: "Onboarding checklist completed" },
        ]),
        ledger: [
          { description: "Model usage", amountCents: 320, kind: "cost", status: "recorded", date: "2026-11-29" },
          { description: "Hosting estimate", amountCents: 100, kind: "cost", status: "recorded", date: "2026-11-29" },
        ],
      },
    ],
  };
}
