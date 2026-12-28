import { resolveCommand } from "../conversations/command-resolver.js";

// A signed device may observe this projection after authentication. Never serialize
// local receipt objects, generated prose, titles or arbitrary source metadata.
type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Record unavailable.");
  return value as RecordValue;
}
function uuid(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value))
    throw Error("Record unavailable.");
  return value;
}
function timestamp(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 8.64e15)
    throw Error("Observation unavailable.");
  return value;
}

// Called by the signed relay only after authenticating the device. Use fresh
// server observations, never a capability object from a request or cached UI.
export function remoteChiefCapabilities(access: {
  locked: boolean; frozen: boolean; paused: boolean; runsEnabled: boolean;
}) {
  if (access.locked !== false || access.frozen !== false) throw Error("Remote access unavailable.");
  return { text: access.paused === false && access.runsEnabled === true,
    commands: "read-only", financialActions: "review-on-mac" } as const;
}

// A legacy text submission must not turn a recognised local question, follow-up
// or allocation into a provider Job. The existing admission guard still applies.
export function remoteTextMessage(value: unknown) {
  const input = record(value);
  if (Object.keys(input).some(key => !["id", "text", "conversationId"].includes(key)) ||
      typeof input.text !== "string" || !input.text.trim() || input.text.length > 4000)
    throw Error("Invalid Chief message.");
  const id = uuid(input.id);
  const conversationId = input.conversationId == null ? null : uuid(input.conversationId);
  const resolution = resolveCommand({ text: input.text, scope: { kind: "portfolio" } });
  if (resolution.status !== "unsupported") {
    return { status: "restricted", message: "Review on your Mac. This request needs local Chief chat." } as const;
  }
  return { id, conversationId, text: input.text, workMode: "text" } as const;
}

const labels = new Map([
  ["seed", "Operating funds"], ["reserve", "Protected reserve"], ["pilotCeiling", "Pilot ceiling"],
  ["additionalProfit", "Additional profit"], ["additionalOwnerPayout", "Additional Owner payout"],
]);
const review = "Review on your Mac. This allocation requires local Owner access.";
const unavailable = "Review on your Mac. This record is unavailable on this device.";

function projectedScope(value: unknown) {
  const scope = record(value);
  if (scope.kind === "portfolio") return { kind: scope.kind };
  if (scope.kind !== "business" && scope.kind !== "record") throw Error("Scope unavailable.");
  const businessId = scope.kind === "business" || scope.businessId != null
    ? typeof scope.businessId === "string" && /^business-[a-f0-9]{24}$/.test(scope.businessId)
      ? scope.businessId : uuid(scope.businessId)
    : undefined;
  return {
    kind: scope.kind,
    ...(businessId && { businessId }),
    ...(scope.kind === "record" && { recordId: uuid(scope.recordId) }),
    ...(Number.isSafeInteger(scope.revision) && { revision: scope.revision }),
  };
}

function cents(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function projectedCommand(value: unknown, conversationId: string, requestId: string) {
  const answer = record(value);
  if (answer.version !== 1 || answer.requestId !== requestId || answer.conversationId !== conversationId ||
      (answer.id != null && answer.id !== requestId)) throw Error("Answer unavailable.");
  const operationId = uuid(answer.operationId);
  const observedAt = timestamp(answer.observedAt);
  const rows = [];
  for (const entry of answer.currency === "AUD" && Array.isArray(answer.rows) ? answer.rows : []) {
    const { key, recorded, calculated, currency } = record(entry);
    if (typeof key !== "string" || !labels.has(key) || (currency != null && currency !== "AUD")) continue;
    rows.push({ key, ...(recorded !== undefined && { recorded: cents(recorded) }),
      ...(calculated !== undefined && { calculated: cents(calculated) }) });
  }
  const kind = answer.kind === "simulation" || answer.kind === "proposal" ? answer.kind : "answer";
  const mode = answer.mode === "by" || answer.mode === "to" ? answer.mode : undefined;
  const alternatives = kind === "simulation" && mode && answer.currency === "AUD" && Array.isArray(answer.alternatives)
    ? answer.alternatives.map(item => {
      const option = record(item);
      return { amountCents: cents(option.amountCents), additionalCents: cents(option.additionalCents),
        resultingCents: cents(option.resultingCents) };
    }) : [];
  const command = {
    version: 1, kind, conversationId, requestId, operationId, observedAt, scope: projectedScope(answer.scope),
    ...(answer.baselineId != null && { baselineId: uuid(answer.baselineId) }),
    ...(answer.parentRequestId != null && { parentRequestId: uuid(answer.parentRequestId) }),
    ...(alternatives.length && { mode, alternatives }),
    ...(answer.proposalId != null && { proposalId: uuid(answer.proposalId) }),
    ...(answer.receiptRef != null && { receiptRef: uuid(answer.receiptRef) }),
    ...(answer.currency === "AUD" && { currency: "AUD" }), rows,
  };
  const money = (amount?: number | null) => amount == null ? "Unknown" : "A$" + (amount / 100).toFixed(2);
  const title = kind === "simulation" ? "Simulation · No changes made" : "Saved answer";
  const output = [title + " · " + new Date(observedAt).toISOString(),
    ...rows.map(row => {
      const amounts = [row.recorded, row.calculated].filter(value => value !== undefined).map(money);
      return labels.get(row.key) + " " + (amounts.join(" → ") || "Unknown");
    }),
    ...alternatives.map(option => (mode === "by" ? "Add " : "Set to ") + money(option.amountCents) +
      " → " + money(option.resultingCents)),
    command.proposalId || kind === "proposal" ? review : rows.length || alternatives.length ? "" : unavailable,
  ].filter(Boolean).join("\n");
  return { id: requestId, command, output };
}

export function remoteChiefHistory(history: { id: string; messages: readonly unknown[] }) {
  const id = uuid(history.id);
  const messages = history.messages.map(value => {
    const message = record(value);
    const turn = uuid(message.id);
    if (message.command != null) return projectedCommand(message.command, id, turn);
    // Existing plain text conversations remain readable. A file, record or
    // research turn can contain private material even in its displayed answer.
    if (message.workMode !== "text" || message.recordContext || message.decisionContext || message.delegation ||
        message.sourcesUnavailable || message.proposal ||
        [message.text, message.output].some(text => typeof text === "string" && /(?:\/api\/|file:\/\/|https?:\/\/(?:localhost|127\.0\.0\.1))/i.test(text)) ||
        ["attachments", "files", "sources", "unassociatedSources", "delegations"].some(key =>
          message[key] != null && (!Array.isArray(message[key]) || message[key].length)))
      return { id: turn, output: unavailable };
    return { id: turn, text: typeof message.text === "string" ? message.text : null,
      output: typeof message.output === "string" ? message.output : null,
      state: typeof message.state === "string" && ["queued", "running", "failed", "succeeded", "blocked"].includes(message.state)
        ? message.state : null };
  });
  return { id, title: "Conversation " + id.slice(0, 8), messages };
}

// The gateway overwrites its marker, including on a rewritten loopback hop.
// These headers can only restrict access. Their absence never proves Owner
// identity, approval, or an executor lease to an effect handler.
export function restrictForwardedChief(path: string, headers: import("node:http").IncomingHttpHeaders) {
  const forwarded = Object.keys(headers).some(key =>
    key === "x-mako-forwarded" || key === "forwarded" || key.startsWith("x-forwarded-"));
  return forwarded && /^\/api\/(?:chief|agents\/chief-of-staff\/conversations|pay-wallet|payments|inbox\/funding|notifications)(?:\/|$)/i.test(path);
}

export function remoteChiefList(list: { conversations: readonly { id: string }[] }) {
  return { conversations: list.conversations.map(({ id }) => ({
    id: uuid(id), title: "Conversation " + id.slice(0, 8),
  })) };
}

// Only the identity of an admitted text message is recoverable here.
// Local commands and financial receipts are observed through history, never retried.
export function remoteTextAdmission(receipt: unknown) {
  const saved = record(receipt);
  if (saved.status === "absent") return { status: "absent" };
  if (saved.status !== "accepted" || saved.workMode !== "text") throw Error("Message unavailable.");
  return { status: "accepted", id: uuid(saved.id), conversationId: uuid(saved.conversationId) };
}

type ChiefPage = { id: string; messages: readonly { id: string }[]; next: string | null };

// The legacy rowid anchor cannot address a local command. Follow the history
// reader's opaque cursors so mixed and legacy conversations use the same scope.
export function remoteChiefAt(read: (id: string, before?: string) => ChiefPage, chat: string, anchor: string) {
  const id = uuid(chat), turn = uuid(anchor);
  const seen = new Set<string>();
  let before: string | undefined;
  for (;;) {
    const page = read(id, before);
    if (page.id !== id) throw Error("Conversation unavailable.");
    const index = page.messages.findIndex(message => message.id === turn);
    if (index >= 0) return remoteChiefHistory({ id, messages: page.messages.slice(0, index + 1) });
    if (!page.next || seen.has(page.next)) throw Error("Message unavailable.");
    seen.add(page.next);
    before = page.next;
  }
}
