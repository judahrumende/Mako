import type { CommandAccess } from "../conversations/command-visibility.js";
import type { CommandReadAccess } from "../conversations/command-records.js";
import fs from "node:fs";
import type Database from "better-sqlite3";
import { agentDirectory, loadAgent } from "../local-config.js";
import { profileIdentity } from "./profile-identity.js";
export { saveChiefProfile } from "./profile-identity.js";
import { fleetPaused } from "../state/fleet-state.js";
import { JobStore } from "../state/jobs.js";
import { chiefSearchActivity } from "../sales.js";
import { readFinanceRecords, type Purchase } from "../manual-finance.js";
import type { workerApprovalStatuses } from "../worker-approval.js";
import { salesDecisions } from "./sales-service.js";
import { workspaceActivity, workspaceChiefEvidence, workspacePendingProposals } from "../jobs/workspace-reads.js";
import { chiefModelCatalog } from "../inference/chief-models.js";
import { readConversationAgent } from "../conversations/conversation-records.js";
import { conversationLists, agentConversation } from "../conversations/history.js";

const chief = "chief-of-staff";

interface Profile {
  name: string;
  avatar: string;
  description: string;
  preference: string;
}

export function chiefExists(): boolean {
  return fs.existsSync(agentDirectory(chief));
}

function withChief<T>(action: (db: Database.Database) => T): T {
  return readConversationAgent(chief, action);
}

function profile(): Profile {
  const config = loadAgent(agentDirectory(chief));
  return { ...profileIdentity(config), description: "", preference: "", ...config.chiefProfile };
}

export function chiefProfile() { return profile(); }
export function chiefConversations(before?: string, archivedBefore?: string, access?: CommandReadAccess) {
  return withChief(db => conversationLists(chief, db, before, archivedBefore, access));
}
export function chiefConversation(id: string, before?: string) { return agentConversation(chief, id, before); }

type DecisionKind = "proposal" | "sales" | "purchase";
type OwnerDecision = { id: string; kind: DecisionKind; title: string; href: string; action: string };

type DecisionFinance = {
  approvals: ReturnType<typeof workerApprovalStatuses> | null;
  purchases: Purchase[] | null;
};

export function workspaceOwnerDecisions({ agentId, jobIds, finance }: {
  agentId?: string; jobIds?: readonly string[]; finance?: DecisionFinance;
} = {}) {
  const rows: OwnerDecision[] = [];
  const unavailable: DecisionKind[] = [];
  const matches = (id: string) => jobIds === undefined || jobIds.includes(id);
  if (!agentId || agentId === chief) try {
    if (finance?.approvals === null) throw new Error("Worker approvals unavailable.");
    const proposals = workspacePendingProposals(-1, finance?.approvals).filter(item => matches(item.id));
    rows.push(...proposals.map(item => ({
      id: item.id, title: item.name, href: `/inbox/worker-proposals/${item.id}`,
      action: item.needsResolution ? "Resolve Worker approval" : "Review proposed agent", kind: "proposal" as const,
    })));
  } catch { unavailable.push("proposal"); }
  if ((!agentId || agentId === chief) && jobIds === undefined) try {
    const decisions = salesDecisions(-1).pending;
    rows.push(...decisions.map(item => ({
      id: item.id, title: item.organization, href: `/jobs/sales?lead=${encodeURIComponent(item.id)}`, action: item.reason, kind: "sales" as const,
    })));
  } catch { unavailable.push("sales"); }
  try {
    const records = finance ? finance.purchases : readFinanceRecords(store => store.purchases()) ?? [];
    if (records === null) throw new Error("Purchases unavailable.");
    const purchases = records.filter(item =>
      item.status === "pending" && (!agentId || item.agent === agentId) &&
      (jobIds === undefined || (item.id.startsWith(`${item.agent}:`) && matches(item.id.slice(item.agent.length + 1)))));
    rows.push(...purchases.map(item => ({
      id: item.id, title: item.merchant, href: `/finance?tab=purchases&agent=${encodeURIComponent(item.agent)}`, action: "Review purchase", kind: "purchase" as const,
    })));
  } catch { unavailable.push("purchase"); }
  return { rows, unavailable };
}

export function chiefOverview(access?: CommandAccess) {
  let identity;
  let identityAvailable = true;
  if (chiefExists()) try {
    identity = withChief(db => {
    const jobs = new JobStore(db, false);
    return { profile: profile(), ...conversationLists(chief, db, undefined, undefined, access),
      paused: fleetPaused() || !!jobs.pauseReason() || jobs.reviews().length > 0 };
    });
  } catch { identityAvailable = false; }
  const checkedAt = Date.now();
  const activity = workspaceActivity(checkedAt, access);
  const { reviews, chargeReviews, partial: partialAgents, ...snapshot } = activity;
  let partial = !identityAvailable || partialAgents.length > 0;
  const attention = reviews.map(job => ({
    title: job.title, href: `/jobs/${job.agentId}/${job.id}`, action: "Review job",
  }));
  attention.push(...chargeReviews.slice(0, 30).map(agent => ({
    title: agent.agentName, href: `/agents/${agent.agentId}?tab=jobs#reviews`,
    action: `Review ${agent.count} model ${agent.count === 1 ? "charge" : "charges"}`,
  })));
  let search = { searchStatus: null, sources: [] } as ReturnType<typeof chiefSearchActivity>;
  let searchUnavailable = false;
  try { search = chiefSearchActivity(); } catch { partial = searchUnavailable = true; }
  const decisions = workspaceOwnerDecisions();
  snapshot.summary.review += decisions.rows.length;
  partial ||= decisions.unavailable.length > 0;
  const decisionLimits = { proposal: 30, sales: 20, purchase: 10 };
  for (const kind of ["proposal", "sales", "purchase"] as const) {
    attention.push(...decisions.rows.filter(row => row.kind === kind).slice(0, decisionLimits[kind])
      .map(({ id, title, href, action }) => ({ title, href, action, ...(kind === "purchase" ? { purchaseId: id } : {}) })));
  }
  snapshot.summary.complete = !partial;
  let composerModels = null;
  if (identity) try { composerModels = chiefModelCatalog(loadAgent(agentDirectory(chief)), agentDirectory(chief)); } catch { /* Model availability is separate from workspace status. */ }
  return { profile: identity?.profile ?? null, composerModels, conversations: identity?.conversations ?? [],
    archivedConversations: identity?.archivedConversations ?? [], conversationsUnavailable: !identityAvailable,
    conversationsNext: identity?.conversationsNext ?? null, archivedConversationsNext: identity?.archivedConversationsNext ?? null,
    ...snapshot, attention, ...search, searchUnavailable, partial,
    ...workspaceChiefEvidence(checkedAt, access), partialAgents, paused: identity?.paused ?? fleetPaused(), operation: undefined };
}
