import type Database from "better-sqlite3";
import { audCents, cents } from "../manual-finance.js";
import type { CommandRequest } from "./command-records.js";
import { fundingComparison, resolveCommand, type CommandCandidate } from "./command-resolver.js";
import { simulateOperatingFunds } from "./command-simulation.js";

type Simulation = NonNullable<ReturnType<typeof simulateOperatingFunds>>;
type Operation = Extract<CommandCandidate, { kind: "simulation" }>;
type SavedSimulation = Omit<Simulation, "rows" | "assumptions"> & {
  baselineId?: string; mode?: "by" | "to"; alternatives?: { additionalCents: number }[];
  rows: { key: string; label: string; recorded?: number | null; calculated: number | null; source: string }[];
  assumptions: { preservePermissions: boolean; initialPilotCeilingCents: number; additionalOperatingCents?: number; reserveCents?: number };
};
type SavedRow = { id: string; answer: string };

export const comparisonsEnabled = () => process.env.ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS === "1" &&
  process.env.ARCHIPELAGO_COMMAND_CENTRE_COMPARISONS === "1";

function money(value: number) {
  return "A$" + (value / 100).toLocaleString("en-AU", { minimumFractionDigits: value % 100 ? 2 : 0 });
}

// Only server-saved evidence from the selected chat can supply a baseline.
// Two candidates suffice to disprove uniqueness, regardless of transcript paging.
export function scenario(db: Database.Database, conversationId: string, referenceId?: string, rootsOnly = false) {
  const rows = db.prepare<[string, string | null, string | null, number], SavedRow>(`
    SELECT id, answer FROM cc_turns WHERE conversationId=? AND kind='simulation'
    AND json_extract(request,'$.scope.kind')='portfolio' AND (? IS NULL OR id=?)
    AND (?=0 OR json_extract(answer,'$.baselineId') IS NULL) LIMIT 2`)
    .all(conversationId, referenceId ?? null, referenceId ?? null, Number(rootsOnly));
  if (rows.length !== 1) return;
  const answer: SavedSimulation = JSON.parse(rows[0].answer);
  if (answer.version !== 1 || answer.kind !== "simulation" || answer.operationType !== "simulation" ||
      answer.state !== "completed" || answer.currency !== "AUD" || answer.assumptions?.preservePermissions !== true ||
      answer.jobId !== null || answer.approvalId !== null) return;
  return { ...answer, id: rows[0].id };
}

function project(seed: number, operation: Operation) {
  const options = [];
  for (const amountCents of operation.amountsCents) {
    try { cents(amountCents); } catch { return; }
    const change = fundingComparison(seed, operation.mode, amountCents);
    if (!change || !change.additionalCents) return;
    options.push({ amountCents, ...change });
  }
  return options;
}

const clarify = { clarification: "Which simulation should I use? Open the one you mean and choose Edit assumptions." };

// Only the separate editor emits this complete instruction with an explicit parent.
// An attached reference is never a source of authority or permission to act.
const edited = /^Recalculate with A\$(\d+(?:\.\d{1,2})?) (more|total) and a protected reserve of A\$(\d+(?:\.\d{1,2})?)\.$/;

// Legacy Job admission must stay closed even when local writing is rolled back.
const acknowledgement = /^(?:yes(?:,? do it)?|do it|go ahead(?: with that)?|let['’]s do that|proceed with that)[.!?]*$/i;

export function isFundingSimulation(text: string, db: Database.Database, route: CommandRequest["route"]) {
  const chat = route.kind === "selected" ? route.conversationId : route.contextConversationId;
  if (chat && acknowledgement.test(text.trim().replace(/\s+/g, " "))) {
    return Boolean(db.prepare("SELECT 1 FROM cc_turns WHERE conversationId=? AND kind='simulation' LIMIT 1").get(chat));
  }
  const direct = resolveCommand({ text, scope: { kind: "portfolio" } });
  if (direct.status === "resolved") return direct.operations.some(op => op.kind === "simulation" && op.subject === "operating-funds");
  return /(?:\$|\bAUD\b)/i.test(text) && /^(?:chief,?\s+)?(?:please\s+)?(?:what about|how about|(?:now )?try|and|use|what if|compare|recalculate)\b/i.test(text.trim());
}

export function compareOperatingFunds(request: CommandRequest, observedAt: number, db: Database.Database, conversationId: string) {
  if (request.modelSelection !== null || request.workMode !== "text" || request.scope.kind !== "portfolio") return;
  const direct = resolveCommand(request);
  const op = direct.status === "resolved" && direct.operations.length === 1 ? direct.operations[0] : undefined;
  const list = op?.kind === "simulation" && op.subject === "operating-funds" && op.amountsCents.length > 1;
  if (op?.kind === "simulation" && op.subject === "operating-funds" && !list && !request.referenceId) {
    const answer = simulateOperatingFunds(op, observedAt);
    if (!answer) return;
    const editable = comparisonsEnabled() && answer.rows.some(row => row.key === "seed" && "recorded" in row && row.recorded != null);
    return { ...answer, mode: op.mode, next: editable ? ["edit_assumptions"] : [] };
  }
  const edit = request.referenceId && edited.exec(request.text);
  if (!comparisonsEnabled() || !list && !edit && direct.status !== "clarify") return;
  const chat = request.route.kind === "selected" ? request.route.conversationId : request.route.contextConversationId;
  if (chat !== conversationId) return;
  if (acknowledgement.test(request.text.trim().replace(/\s+/g, " "))) {
    return { clarification: "A simulation can’t approve funding. Request a separate review and specify the amount and source." };
  }
  // A list compares original baselines. A singular follow-up needs a unique scenario.
  const parent = scenario(db, conversationId, request.referenceId, list && !request.referenceId);
  if (!parent) return list || /^(?:what about|how about|try|compare)\b/i.test(request.text.trim()) ? clarify : undefined;
  const reference = { id: parent.id, scope: request.scope, mode: parent.mode ?? "by" };
  if (edit && (edit[2] === "total") !== (reference.mode === "to")) return;
  const resolved = resolveCommand({ text: edit ? "What about A$" + edit[1] + "?" : request.text, scope: request.scope, reference });
  if (resolved.status !== "resolved" || resolved.operations.length !== 1) return;
  const operation = resolved.operations[0];
  if (operation.kind !== "simulation" || operation.subject !== "operating-funds" ||
      !list && operation.referenceId !== parent.id) return;
  const baseline = parent.baselineId ? scenario(db, conversationId, parent.baselineId, true) : parent;
  const seed = baseline?.rows.find(row => row.key === "seed")?.recorded;
  if (!baseline || seed == null) return { clarification: "Check the original operating funds in Finance before comparing." };
  const alternatives = project(seed, operation);
  if (!alternatives?.length) return;
  const only = alternatives.length === 1 ? alternatives[0] : undefined;
  const recordedReserve = baseline.rows.find(row => row.key === "reserve")?.recorded;
  if (recordedReserve == null) return;
  const previousReserve = parent.assumptions.reserveCents ?? recordedReserve;
  let reserveCents = previousReserve;
  if (edit) {
    try { reserveCents = audCents(edit[3], 0); } catch { return; }
  }
  if (alternatives.some(option => reserveCents > option.resultingCents)) {
    return { clarification: "The protected reserve cannot exceed the simulated operating funds." };
  }
  const previousAmount = parent.assumptions.additionalOperatingCents;
  const changedInputs = [];
  const changes = [];
  if (only && only.additionalCents !== previousAmount) {
    changedInputs.push("additionalOperatingCents");
    changes.push("Additional operating funds · " + (previousAmount == null ? "" : money(previousAmount) + " → ") + money(only.additionalCents));
  }
  if (reserveCents !== previousReserve) {
    changedInputs.push("reserveCents");
    changes.push(`Protected reserve · ${money(previousReserve)} → ${money(reserveCents)} (simulation only)`);
  }
  const recommendation = "I'd keep the money available for now. Extra sales from funding are still uncertain.";
  const date = new Date(baseline.observedAt).toLocaleString("en-AU", {
    timeZone: "Australia/Perth", dateStyle: "medium", timeStyle: "short",
  });
  const limitations = [
    ...changes.map(change => "Changed assumption · " + change),
    `Uses the ${money(seed)} recorded on ${date} AWST. Existing permissions stay the same.`,
    "Assumes the initial pilot policy still applies. Remaining spending authority is unknown.",
  ];
  const detail = alternatives.map(option =>
    `${money(seed)} + ${money(option.additionalCents)} = ${money(option.resultingCents)}`).join("\n");
  const rows = alternatives.map((option, index) => ({
    key: only ? "seed" : "option-" + index, label: only ? "Operating funds" : "Add " + money(option.additionalCents),
    recorded: seed, calculated: option.resultingCents, source: "budget",
  }));
  const shared = baseline.rows.filter(row => row.key !== "seed").map(row =>
    row.key === "reserve" ? { ...row, calculated: reserveCents } : row);
  return {
    version: 1 as const, kind: "simulation", operationType: "simulation", state: "completed" as const, currency: "AUD",
    observedAt, baselineId: baseline.id, baselineObservedAt: baseline.observedAt, parentRequestId: parent.id,
    mode: operation.mode, alternatives, changedInputs,
    assumptions: { reserveCents, preservePermissions: true, initialPilotCeilingCents: baseline.assumptions.initialPilotCeilingCents,
      ...(only && { additionalOperatingCents: only.additionalCents }) },
    coverage: baseline.coverage, sources: baseline.sources.map(source => source.id === "budget" ? { ...source, detail } : source),
    rows: [...rows, ...shared], recommendation, limitations, next: ["edit_assumptions"], jobId: null, approvalId: null,
    output: [recommendation, "Simulation · No changes made", ...alternatives.map(option =>
      `Add ${money(option.additionalCents)} · ${money(seed)} → ${money(option.resultingCents)}`),
      ...shared.map(row => row.label + " · " + (row.recorded == null || row.calculated == null ? "Unknown" :
        money(row.recorded) + (row.calculated === row.recorded ? " unchanged" : " → " + money(row.calculated)))),
      ...limitations].join("\n"),
  };
}
