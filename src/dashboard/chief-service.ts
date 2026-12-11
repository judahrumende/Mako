import fs from "node:fs";
import type Database from "better-sqlite3";
import { agentDirectory, loadAgent, saveChiefAgentProfile } from "../local-config.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { fleetPaused } from "../state/fleet-state.js";
import { JobStore } from "../state/jobs.js";
import { chiefSearchActivity } from "../sales.js";
import { withFinance } from "../manual-finance.js";
import { workerApprovalStatuses } from "../worker-approval.js";
import { salesDecisions } from "./sales-service.js";
import { workspaceActivity, workspaceChiefEvidence, workspaceProposals } from "../jobs/workspace-reads.js";
import { chiefModelCatalog } from "../inference/chief-models.js";
import { ConversationInputError, readConversationAgent } from "../conversations/conversation-records.js";
import { conversationLists, agentConversation } from "../conversations/history.js";

const chief = "chief-of-staff";
const presets = new Set(["initials", "ink", "sage", "rose", "violet"]);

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

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ConversationInputError("Enter valid conversation details.");
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number, label: string, optional = false): string {
  if (typeof value !== "string" || value.length > max || (!optional && !value.trim())) throw new ConversationInputError(`Enter ${label} up to ${max} characters.`);
  return value.trim();
}

function profile(): Profile {
  const config = loadAgent(agentDirectory(chief));
  return { name: config.name, avatar: "initials", description: "", preference: "", ...config.chiefProfile };
}

function avatar(value: unknown): string {
  if (typeof value !== "string" || value.length > 150_000) throw new ConversationInputError("Choose a smaller avatar.");
  if (presets.has(value)) return value;
  const plain = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!plain?.[1]) throw new ConversationInputError("Choose a PNG avatar.");
  const buffer = Buffer.from(plain[1], "base64");
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      buffer.toString("ascii", 12, 16) !== "IHDR" || buffer.readUInt32BE(16) < 1 || buffer.readUInt32BE(16) > 256 ||
      buffer.readUInt32BE(20) < 1 || buffer.readUInt32BE(20) > 256) throw new ConversationInputError("Choose a resized PNG avatar.");
  return value;
}

export async function saveChiefProfile(input: unknown) {
  const data = record(input);
  const name = text(data.name, 120, "a name");
  const image = avatar(data.avatar);
  const description = text(data.description ?? "", 240, "a description", true);
  const preference = text(data.preference ?? "", 240, "a communication preference", true);
  if (!chiefExists()) throw new ConversationInputError("Set up your Chief of Staff first.");
  const saved = await withWorkerLock(agentDirectory(chief), async () => {
    saveChiefAgentProfile(agentDirectory(chief), name, { avatar: image, description, preference });
    return profile();
  });
  if (!saved) throw new ConversationInputError("Your team is working. Try saving the profile when the current job finishes.");
  return saved;
}

export function chiefProfile() { return profile(); }
export function chiefConversations(before?: string, archivedBefore?: string) {
  return withChief(db => conversationLists(chief, db, before, archivedBefore));
}
export function chiefConversation(id: string, before?: string) { return agentConversation(chief, id, before); }

type DecisionKind = "proposal" | "sales" | "purchase";
type OwnerDecision = { id: string; kind: DecisionKind; title: string; href: string; action: string };

export function workspaceOwnerDecisions(agentId?: string, jobIds?: readonly string[]) {
  const rows: OwnerDecision[] = [];
  const unavailable: DecisionKind[] = [];
  const matches = (id: string) => jobIds === undefined || jobIds.includes(id);
  if (!agentId || agentId === chief) try {
    const approvals = workerApprovalStatuses();
    const proposals = workspaceProposals(-1).filter(item => {
      const state = approvals.get(item.id)?.state;
      return matches(item.id) && state !== "created" && state !== "retired";
    });
    rows.push(...proposals.map(item => ({
      id: item.id, title: item.name, href: `/inbox/worker-proposals/${item.id}`, action: "Review proposed agent", kind: "proposal" as const,
    })));
  } catch { unavailable.push("proposal"); }
  if ((!agentId || agentId === chief) && jobIds === undefined) try {
    const decisions = salesDecisions(-1).pending;
    rows.push(...decisions.map(item => ({
      id: item.id, title: item.organization, href: `/work?view=sales&lead=${encodeURIComponent(item.id)}`, action: item.reason, kind: "sales" as const,
    })));
  } catch { unavailable.push("sales"); }
  try {
    const purchases = withFinance(finance => finance.purchases().filter(item =>
      item.status === "pending" && (!agentId || item.agent === agentId) &&
      (jobIds === undefined || (item.id.startsWith(`${item.agent}:`) && matches(item.id.slice(item.agent.length + 1))))));
    rows.push(...purchases.map(item => ({
      id: item.id, title: item.merchant, href: `/finance?tab=purchases&agent=${encodeURIComponent(item.agent)}`, action: "Review purchase", kind: "purchase" as const,
    })));
  } catch { unavailable.push("purchase"); }
  return { rows, unavailable };
}

export function chiefOverview() {
  let identity;
  let identityAvailable = true;
  if (chiefExists()) try {
    identity = withChief(db => {
    const jobs = new JobStore(db, false);
    return { profile: profile(), ...conversationLists(chief, db),
      paused: fleetPaused() || !!jobs.pauseReason() || jobs.reviews().length > 0 };
    });
  } catch { identityAvailable = false; }
  const checkedAt = Date.now();
  const activity = workspaceActivity(checkedAt);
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
      .map(({ title, href, action }) => ({ title, href, action })));
  }
  snapshot.summary.complete = !partial;
  let composerModels = null;
  if (identity) try { composerModels = chiefModelCatalog(loadAgent(agentDirectory(chief)), agentDirectory(chief)); } catch { /* Model availability is separate from workspace status. */ }
  return { profile: identity?.profile ?? null, composerModels, conversations: identity?.conversations ?? [],
    archivedConversations: identity?.archivedConversations ?? [], conversationsUnavailable: !identityAvailable,
    conversationsNext: identity?.conversationsNext ?? null, archivedConversationsNext: identity?.archivedConversationsNext ?? null,
    ...snapshot, attention, ...search, searchUnavailable, partial,
    ...workspaceChiefEvidence(checkedAt), partialAgents, paused: identity?.paused ?? fleetPaused(), operation: undefined };
}
