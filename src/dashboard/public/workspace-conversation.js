import { button, el, get, retainJobEvidence, workspaceIcon } from "./workspace-ui.js";
import { copyJob } from "./job-export.js";

const replyTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function fitConversationEditor(editor) {
  if (CSS.supports("field-sizing", "content")) return () => {};
  function resize() {
    const top = editor.scrollTop;
    editor.style.height = "auto";
    editor.style.height = `${editor.scrollHeight}px`;
    editor.scrollTop = top;
  }
  let measure;
  new ResizeObserver(([entry]) => {
    const next = `${entry.contentRect.width}:${getComputedStyle(editor).fontSize}`;
    if (measure === next) return;
    measure = next;
    // WebKit measures the composer again when comparison reflow changes its width.
    // Don't change the observed box during the same resize delivery.
    requestAnimationFrame(() => { if (editor.isConnected && measure === next) resize(); });
  }).observe(editor);
  return resize;
}

export function readingPosition(scroll) {
  const top = scroll.getBoundingClientRect().top;
  const node = [...scroll.querySelectorAll(".chief-date-stamp, [data-cloud=owner], .chat-reply-header, .ws-run-activity, .chief-provisional-label, .chief-answer > *, .agents-job-answer > *, .chief-turn-details, .worker-chat-error")]
    .find(item => !item.hidden && item.getBoundingClientRect().bottom > top + 1);
  if (!node) return;
  const parent = node.parentElement;
  const index = [...parent.children].indexOf(node);
  const offset = node.getBoundingClientRect().top - top;
  return () => {
    const current = node.isConnected ? node : parent.children[index];
    if (current?.isConnected) scroll.scrollTop += current.getBoundingClientRect().top - scroll.getBoundingClientRect().top - offset;
  };
}

function arrive(node) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  node.classList.add("chat-arriving");
  const finish = event => {
    if (event.target !== node) return;
    node.classList.remove("chat-arriving");
    node.removeEventListener("animationend", finish);
    node.removeEventListener("animationcancel", finish);
  };
  node.addEventListener("animationend", finish);
  node.addEventListener("animationcancel", finish);
}

export function presentTurn(turn, arriving, follow) {
  if (follow && arriving) arrive(turn.owner);
  if (turn.received.hidden) {
    turn.waitingForAnswer ??= true;
  } else {
    if (follow && (arriving || turn.waitingForAnswer)) arrive(turn.received);
    turn.waitingForAnswer = false;
  }
}

export function createReplyHeader(author, activity, received, answer) {
  received.dataset.cloud = "answer";
  const timestamp = el("time");
  const feedback = el("span", "chat-copy-feedback");
  feedback.setAttribute("role", "status");
  let raw = "", timer, copyRequest = 0;
  const copy = button(workspaceIcon("copy"), async () => {
    const request = ++copyRequest;
    const message = await copyJob(raw);
    if (request !== copyRequest || copy.hidden) return;
    feedback.textContent = message;
    feedback.dataset.visible = "true";
    clearTimeout(timer);
    timer = setTimeout(() => { delete feedback.dataset.visible; }, 2500);
  }, "chief-control chief-copy");
  copy.title = "Copy response";
  copy.setAttribute("aria-label", copy.title);
  copy.hidden = timestamp.hidden = true;
  const element = el("div", "chat-reply-header", author, timestamp, copy, feedback);
  const plain = activity?.element.querySelector(".ws-run-plain");
  const toggle = activity?.element.querySelector(".ws-run-toggle");
  const timeline = activity?.element.querySelector(".ws-run-timeline");
  function update({ state, finishedAt, result, events = [] }) {
    const active = ["queued", "running", "streaming"].includes(state);
    const end = finishedAt == null ? null : new Date(finishedAt);
    timestamp.hidden = !end || !Number.isFinite(end.getTime());
    if (!timestamp.hidden) {
      timestamp.dateTime = end.toISOString();
      timestamp.textContent = replyTime.format(end);
      timestamp.title = end.toLocaleString();
    }
    raw = result.text;
    copy.hidden = active || !raw || received.hidden;
    if (copy.hidden && document.activeElement === copy) {
      answer.tabIndex = -1;
      answer.focus({ preventScroll: true });
    }
    if (!activity) return;
    for (const row of [plain, toggle]) {
      if (active && row === (plain.hidden ? toggle : plain)) row.dataset.cloud = "pending";
      else delete row.dataset.cloud;
    }
    if (activity.element.classList.contains("chat-tasks")) return;
    timeline.parentElement.classList.toggle("cloud-plan", timeline.childElementCount > 1);
    const current = active ? events.findLastIndex(event => event.observation && !event.stale) : -1;
    const previous = timeline.querySelector('[aria-current="step"]');
    if (previous !== timeline.children[current]) {
      previous?.removeAttribute("aria-current");
      timeline.children[current]?.setAttribute("aria-current", "step");
    }
  }
  return { element, copy, update };
}

export const uuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const sameSelection = (a, b) => a.id === b.id && a.automatic === b.automatic && a.draftId === b.draftId;
const draftKey = selection => selection.id || selection.draftId || "new";
const sameModel = (a, b) => (a ?? null) === (b ?? null) || Boolean(a && b && a.provider === b.provider && a.model === b.model);
const matches = (request, receipt) => receipt.id === request.id && uuid(receipt.conversationId) &&
  (request.route.kind === "automatic" || receipt.conversationId === request.route.conversationId);
const matchesReceipt = (request, receipt) => matches(request, receipt) &&
  (!request.command || JSON.stringify(receipt.scope) === JSON.stringify(request.scope ?? { kind: "portfolio" }) &&
    receipt.referenceId === request.referenceId && receipt.contextRevision === request.contextRevision && receipt.contextAgent === request.contextAgent) && receipt.text === request.text && Object.hasOwn(receipt, "modelSelection") &&
  receipt.workMode === request.workMode && sameModel(receipt.modelSelection, request.modelSelection) &&
  JSON.stringify(receipt.route) === JSON.stringify(request.route);

export function conversationSelection(params) {
  const id = params.get("chat");
  return { id, automatic: params.get("new") !== "1" && (!id || params.get("auto") === "1") };
}

export function conversationUrl(base, { id, automatic }) {
  const url = new URL(base, location.origin);
  for (const key of ["chat", "auto", "new", "run"]) url.searchParams.delete(key);
  if (id) {
    url.searchParams.set("chat", id);
    if (automatic) url.searchParams.set("auto", "1");
  } else if (!automatic) url.searchParams.set("new", "1");
  else if (url.pathname === "/agents") url.searchParams.set("auto", "1");
  return url.pathname + url.search + url.hash;
}

function makeRequest({ id, text, command = false, referenceId, scope, contextRevision, contextAgent, workMode = "text", draftMode = workMode, modelSelection, origin, route, create = false, draft, draftText = text, retryRejection }) {
  // A local command is always text-only. Keep the originating composer choice
  // separately so acknowledgement and recovery can restore it without upgrading the request.
  return Object.freeze({ id, text, ...(referenceId && { referenceId }),
    ...(command ? { command: true, scope: Object.freeze({ ...(scope ?? { kind: "portfolio" }) }),
      contextRevision, contextAgent, workMode: "text", draftMode } : { workMode, draftMode: workMode }),
    modelSelection: modelSelection == null ? null : Object.freeze({ ...modelSelection }),
    origin: Object.freeze({ ...origin }), route: Object.freeze({ ...route }), create, draft, draftText,
    ...(typeof retryRejection === "string" ? { retryRejection } : {}) });
}

function validRequest(request) {
  return request && (request.referenceId === undefined || request.command && uuid(request.referenceId)) &&
    (request.command === undefined || request.command === true) && uuid(request.id) && typeof request.text === "string" &&
    (request.command ? request.workMode === "text" : request.workMode === "files" || request.workMode === "text") &&
    (request.draftMode === undefined || request.draftMode === "files" || request.draftMode === "text") &&
    request.origin && (request.origin.draftId === undefined || uuid(request.origin.draftId)) && (request.origin.id === null || uuid(request.origin.id)) && typeof request.origin.automatic === "boolean" &&
    (request.route?.kind === "automatic" ? request.route.contextConversationId === null || uuid(request.route.contextConversationId)
      : request.route?.kind === "selected" && uuid(request.route.conversationId)) &&
    (request.retryRejection === undefined || typeof request.retryRejection === "string" && request.retryRejection.length > 0) &&
    (request.draft === "new" || uuid(request.draft)) && typeof request.draftText === "string";
}

function belongsHere(request, selection) {
  return sameSelection(request.origin, selection) ||
    (request.create && !selection.automatic && request.route.conversationId === selection.id);
}

function migrate(agentId, key) {
  const storage = sessionStorage;
  const read = name => {
    try { return JSON.parse(storage.getItem(name)); } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  };
  const drafts = {};
  const pending = [];
  const migrated = [];
  if (agentId === "chief-of-staff") {
    const draftName = "archipelago.chief.drafts";
    const pendingName = "archipelago.chief.pending";
    const oldDrafts = read(draftName);
    if (Array.isArray(oldDrafts)) for (const item of oldDrafts) {
      if ((item?.id === "new" || uuid(item?.id)) && typeof item.text === "string") drafts[item.id] = item.text;
    }
    const old = read(pendingName);
    if (old && uuid(old.id) && typeof old.text === "string" && (uuid(old.chatId) || (old.automatic && old.chatId === null))) {
      const origin = { id: old.create ? null : old.chatId, automatic: Boolean(old.automatic) };
      const draft = draftKey(origin);
      pending.push(makeRequest({ ...old, origin, draft,
        route: old.automatic ? { kind: "automatic", contextConversationId: old.chatId } : { kind: "selected", conversationId: old.chatId },
        draftText: drafts[draft]?.trim() === old.text ? drafts[draft] : old.text }));
    }
    migrated.push(draftName, pendingName);
  } else {
    const prefix = `archipelago.worker-chat:${agentId}:`;
    for (const name of Object.keys(storage)) {
      if (!name.startsWith(`${prefix}draft:`)) continue;
      const draft = name.slice(`${prefix}draft:`.length);
      const text = read(name);
      if ((draft === "new" || uuid(draft)) && typeof text === "string") drafts[draft] = text;
      migrated.push(name);
    }
    for (const name of Object.keys(storage)) {
      if (!name.startsWith(`${prefix}pending:`)) continue;
      const target = name.slice(`${prefix}pending:`.length);
      const old = read(name);
      if (old && uuid(old.id) && typeof old.text === "string" && (target === "auto" || uuid(target))) {
        const automatic = target === "auto";
        const origin = { id: automatic ? old.contextConversationId ?? null : target, automatic };
        pending.push(makeRequest({ ...old, origin, draft: draftKey(origin),
          route: automatic ? { kind: "automatic", contextConversationId: origin.id } : { kind: "selected", conversationId: target } }));
      }
      migrated.push(name);
    }
  }
  const stored = { drafts, draftModes: {}, pending: [...new Map(pending.filter(validRequest).map(request => [request.id, request])).values()] };
  if (Object.keys(drafts).length || stored.pending.length) {
    storage.setItem(key, JSON.stringify(stored));
    for (const name of migrated) {
      try { storage.removeItem(name); } catch { /* The committed collection takes precedence over legacy keys. */ }
    }
  }
  return stored;
}

function readStorage(agentId, key) {
  const raw = sessionStorage.getItem(key);
  if (raw === null) return migrate(agentId, key);
  const saved = JSON.parse(raw);
  if (!saved || !saved.drafts || !Array.isArray(saved.pending) || !saved.pending.every(validRequest)) {
    throw new Error("Saved conversation state unavailable.");
  }
  return { drafts: saved.drafts, draftModes: Object.fromEntries(Object.entries(saved.draftModes ?? {}).filter(([, mode]) => mode === "files" || mode === "text")), pending: saved.pending.map(makeRequest) };
}

export function hasPendingConversation(agentId) {
  try {
    return readStorage(agentId, `archipelago.conversation:${agentId}:v1`).pending.length > 0;
  } catch {
    return true;
  }
}

function mergeHistory(previous, incoming) {
  const retained = new Map(previous.map((message, index) => [message.id, index]));
  const overlap = incoming.findIndex(message => retained.has(message.id));
  const prefix = overlap === -1 || overlap > 0 ? [] : previous.slice(0, retained.get(incoming[overlap].id));
  const updated = incoming.map(message => retainJobEvidence(previous[retained.get(message.id)], message));
  return [...new Map([...prefix, ...updated].map(message => [message.id, message])).values()];
}

export function createConversation({ agentId, base, initialSelection, changed, followingLatest }) {
  const storageKey = `archipelago.conversation:${agentId}:v1`;
  let stored = { drafts: {}, draftModes: {}, pending: [] };
  const volatileDrafts = new Map();
  let selection = Object.freeze({ ...initialSelection });
  let generation = 0, historyGeneration = 0, initialized = false;
  let suspended = false, lifecycle = 0;
  let conversation = null, cursor = null, loading = false, loadingEarlier = false, expanded = false;
  let historyTask, historyError = "", earlierError = "", submissionError = "", storageReadError = "", storageWriteError = "";
  let busy = false, recoveryTask, awaiting = null;
  const outcomes = new Map();
  const unsavedRejections = new Map();
  const rejectionFor = request => request?.retryRejection ?? unsavedRejections.get(request?.id) ??
    stored.pending.find(item => item.id === request?.id)?.retryRejection;
  const notify = (type, arrivingId) => {
    if (!suspended) changed({ type, arrivingId,
      restoreDraft: ["selection", "accepted", "draft", "settled", "recovery"].includes(type),
      historyChanged: ["selection", "history", "earlier"].includes(type) || Boolean(arrivingId),
    });
  };
  const pendingHere = () => stored.pending.find(request => belongsHere(request, selection));
  const currentRequest = () => pendingHere() ?? stored.pending[0];
  const state = {
    get selection() { return selection; },
    get conversation() { return conversation; },
    get cursor() { return cursor; },
    get loading() { return loading; },
    get loadingEarlier() { return loadingEarlier; },
    get historyError() { return historyError; },
    get composerError() {
      return storageReadError || storageWriteError ||
        (outcomes.get(currentRequest()?.id) === "mismatch" ? "The saved message does not match this request. No new message has been sent." : "") ||
        (rejectionFor(currentRequest()) ? `${rejectionFor(currentRequest())} The earlier submission is still unconfirmed.` : "") ||
        submissionError || earlierError;
    },
    get pending() { return stored.pending; },
    get pendingHere() { return pendingHere(); },
    get busy() { return busy; },
    get suspended() { return suspended; },
    get awaiting() { return awaiting; },
    get draft() {
      return pendingHere()?.text ?? volatileDrafts.get(draftKey(selection))?.text ?? stored.drafts[draftKey(selection)] ?? "";
    },
    get workMode() {
      return pendingHere()?.draftMode ?? volatileDrafts.get(draftKey(selection))?.workMode ?? stored.draftModes[draftKey(selection)];
    },
    get recoveryNotice() {
      const here = pendingHere();
      const count = stored.pending.length;
      const request = here ?? stored.pending[0];
      const status = outcomes.get(request?.id);
      const checkOnly = Boolean(rejectionFor(request));
      const prefix = count > 1 ? `${count} messages awaiting confirmation. ` : "";
      const message = busy ? "Saving message…" : here
        ? checkOnly ? "Waiting to confirm the earlier submission before editing or sending again."
          : status === "unavailable" ? "Couldn’t check the submission. Retry uses the same message ID."
          : status === "absent" ? "No saved message found yet. Retry uses the same message ID."
          : "Message not yet confirmed. Retry uses the same message ID."
        : count ? "A message in another chat is awaiting confirmation." : "";
      return {
        message: prefix + message,
        retryVisible: Boolean(here && !busy),
        checkOnly,
        linkSelection: !here && request ? request.create ? { id: request.route.conversationId, automatic: false } : request.origin : null,
      };
    },
  };

  function composer({ ready, observed, local = false, paused, allowPaused, canSend, canRetry, canCheck = canRetry, canAuthorize, subscriptionFirst }) {
    const here = pendingHere();
    const archived = Boolean(conversation?.archived);
    const active = Boolean(conversation?.messages.some(message => ["queued", "running"].includes(message.state)));
    const editorDisabled = (!ready || archived) && !here;
    const pauseBlocks = paused && !allowPaused;
    const workMode = state.workMode ?? (subscriptionFirst || !canAuthorize ? "text" : "files");
    const blockedWork = workMode === "files" && !canAuthorize;
    const recoveryNotice = state.recoveryNotice;
    return {
      editorDisabled, editorReadOnly: Boolean(here), modeLocked: Boolean(editorDisabled || here),
      workMode, blockedWork, active, recoveryNotice,
      retryAllowed: Boolean(recoveryNotice.retryVisible && (recoveryNotice.checkOnly ? canCheck : canRetry && !pauseBlocks)),
      sendAllowed: Boolean(ready && observed && (local || canSend && !pauseBlocks) && !historyError && (!selection.id || conversation) && !archived &&
        (local || !blockedWork) && !busy && !stored.pending.length && !awaiting && (local || selection.automatic || !active) && state.draft.trim()),
    };
  }

  function invalidateHistory() {
    historyGeneration++;
    historyTask = undefined;
    loading = loadingEarlier = false;
  }

  function suspend() {
    if (suspended) return;
    suspended = true;
    lifecycle++;
    generation++;
    invalidateHistory();
  }

  function reloadStorage() {
    try {
      stored = readStorage(agentId, storageKey);
      storageReadError = "";
      return true;
    } catch {
      storageReadError = "Couldn’t read saved messages. No new message can be sent until storage is available.";
      return false;
    }
  }

  function commit(change) {
    if (!reloadStorage()) return false;
    const next = { drafts: { ...stored.drafts }, draftModes: { ...stored.draftModes },
      pending: stored.pending.map(item => unsavedRejections.has(item.id)
        ? makeRequest({ ...item, retryRejection: unsavedRejections.get(item.id) }) : item) };
    change(next);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(next));
      stored = next;
      unsavedRejections.clear();
      storageWriteError = "";
      return true;
    } catch {
      storageWriteError = "Couldn’t save conversation state on this device. Check storage before sending.";
      return false;
    }
  }

  function saveDraft(text, mode = state.workMode) {
    const key = draftKey(selection);
    if (commit(next => {
      if (text) next.drafts[key] = text;
      else delete next.drafts[key];
      if (mode === "files" || mode === "text") next.draftModes[key] = mode;
    })) volatileDrafts.delete(key);
    else { volatileDrafts.set(key, { text, workMode: mode }); notify("storage"); }
  }

  function restore() {
    suspended = false;
    reloadStorage();
    notify("draft");
  }

  function select(next) {
    if (sameSelection(next, selection)) return;
    selection = Object.freeze({ ...next });
    generation++;
    conversation = null;
    cursor = null;
    expanded = false;
    invalidateHistory();
    historyError = earlierError = submissionError = "";
    awaiting = null;
    notify("selection");
  }

  function initialize(latestId, allowAutomatic = true) {
    if (initialized) return;
    reloadStorage();
    initialized = true;
    if (allowAutomatic && selection.automatic && !selection.id) {
      const request = stored.pending.find(item => item.origin.automatic);
      const id = request ? request.origin.id : latestId;
      if (id) select({ id, automatic: true });
    }
    notify("draft");
  }

  async function page(id, before) {
    if (!uuid(id)) throw new Error("Invalid conversation ID.");
    return get(`${base}/${encodeURIComponent(id)}${before ? `?before=${encodeURIComponent(before)}` : ""}`);
  }

  function readHistory(earlier = false) {
    if (suspended || !selection.id) return Promise.resolve();
    if (historyTask) return historyTask;
    if (earlier && (!cursor || !conversation)) return Promise.resolve();
    const requested = selection.id, version = historyGeneration;
    const previous = conversation?.messages ?? [];
    const before = cursor;
    loading = true;
    loadingEarlier = earlier;
    earlierError = "";
    notify("loading");
    historyTask = (async () => {
      try {
        const latest = await page(requested, earlier ? before : undefined);
        if (version !== historyGeneration) return;
        let arrivingId;
        if (earlier) {
          expanded = true;
          conversation = { ...conversation, messages: [...new Map([...latest.messages, ...previous].map(message => [message.id, message])).values()] };
          cursor = latest.next;
        } else {
          let incoming = latest.messages, next = latest.next;
          const retained = new Set(previous.map(message => message.id));
          // Keep the server page (and its exact high-water cursor) while
          // following completed local reads. Never evict an expanded page,
          // a reading anchor, a Job, or a turn with a decision attached.
          const latestOnly = !expanded && next && followingLatest?.() && previous.every(message =>
            message.command?.state === "completed" && !message.funding?.length);
          while (!latestOnly && previous.length && next && !incoming.some(message => retained.has(message.id))) {
            const older = await page(requested, next);
            if (version !== historyGeneration) return;
            incoming = [...older.messages, ...incoming];
            next = older.next;
          }
          const messages = latestOnly ? incoming : mergeHistory(previous, incoming);
          const last = messages.at(-1);
          if (last && !retained.has(last.id) && (conversation || last.id === awaiting)) arrivingId = last.id;
          cursor = !latestOnly && previous.length && messages[0]?.id === previous[0].id ? before : next;
          conversation = { ...latest, messages };
          historyError = "";
          awaiting = null;
        }
        notify(earlier ? "earlier" : "history", arrivingId);
      } catch {
        if (version !== historyGeneration) return;
        if (earlier) earlierError = "Couldn’t load earlier messages. Try again.";
        else historyError = "Couldn’t refresh this conversation.";
        notify("history");
      } finally {
        if (version === historyGeneration) {
          loading = loadingEarlier = false;
          historyTask = undefined;
          notify("loading");
        }
      }
    })();
    return historyTask;
  }

  function settle(request, accepted) {
    let present = false;
    const saved = commit(next => {
      present = next.pending.some(item => item.id === request.id);
      if (!present) return;
      next.pending = next.pending.filter(item => item.id !== request.id);
      if (request.referenceId) return; // The assumptions editor owns no composer draft.
      const draftUnchanged = next.drafts[request.draft] === request.draftText &&
        (next.draftModes[request.draft] === undefined || next.draftModes[request.draft] === request.draftMode);
      if (accepted) {
        if (draftUnchanged) {
          delete next.drafts[request.draft];
          if (!request.origin.id) delete next.draftModes[request.draft];
        }
        const target = accepted.conversationId;
        if (!next.drafts[target] && !volatileDrafts.has(target)) {
          next.draftModes[target] = request.draftMode;
        }
      } else {
        const target = request.create && request.route.conversationId === selection.id
          ? request.route.conversationId : request.draft;
        if (!Object.hasOwn(next.drafts, target) || target === request.draft && draftUnchanged) {
          next.drafts[target] = request.draftText;
          next.draftModes[target] = request.draftMode;
          if (target !== request.draft && draftUnchanged) {
            delete next.drafts[request.draft];
            delete next.draftModes[request.draft];
          }
        }
      }
    });
    if (saved && present) outcomes.delete(request.id);
    if (!saved) notify("storage");
    return saved && present;
  }

  function confirm(request, accepted, version, source = "lookup") {
    if (!settle(request, accepted)) return false;
    submissionError = "";
    let arrivingId;
    if (version === generation && belongsHere(request, selection)) {
      select({ id: accepted.conversationId, automatic: request.origin.automatic });
      if (source !== "lookup") awaiting = request.id;
      // A fresh, matched local read is already committed. Show it while the
      // authoritative page reconciles order, decisions and current access.
      // Recovery and proposals always wait for that page.
      if (source === "post" && request.command && accepted.status === "accepted" &&
          accepted.requestId === request.id && accepted.version === 1 && accepted.state === "completed" &&
          ["answer", "simulation"].includes(accepted.kind) && accepted.jobId === null && accepted.approvalId === null &&
          conversation?.id === accepted.conversationId && !conversation.archived &&
          !conversation.messages.some(message => message.id === request.id)) {
        const turn = { id: request.id, text: request.text, sender: "You", command: accepted,
          createdAt: accepted.createdAt, finishedAt: accepted.observedAt, output: accepted.output, state: "succeeded" };
        conversation = { ...conversation, messages: [...conversation.messages, turn] };
        arrivingId = request.id;
      }
    }
    if (accepted.conversationId === selection.id) {
      invalidateHistory();
      historyError = "Checking the saved conversation…";
    }
    notify("accepted", arrivingId);
    return true;
  }

  async function lookup(request) {
    try {
      const path = request.command ? "/api/chief/commands" : `${base}/messages`;
      const receipt = await get(`${path}/${encodeURIComponent(request.id)}`);
      if (receipt.status === "accepted") return matchesReceipt(request, receipt) ? receipt : { status: "mismatch" };
      if (receipt.status === "absent") return receipt;
    } catch {}
    return { status: "unavailable" };
  }

  async function check(request, version) {
    const life = lifecycle;
    const receipt = await lookup(request);
    if (suspended || life !== lifecycle) return "unavailable";
    outcomes.set(request.id, receipt.status);
    if (receipt.status === "accepted") confirm(request, receipt, version);
    else if (receipt.status === "absent" && rejectionFor(request)) {
      const error = rejectionFor(request);
      if (settle(request, false) && belongsHere(request, selection)) submissionError = error;
    }
    return receipt.status;
  }

  async function refresh() {
    if (suspended) return;
    if (reloadStorage() && !busy && stored.pending.length && !recoveryTask) {
      if (unsavedRejections.size) commit(() => {});
      const version = generation;
      recoveryTask = (async () => {
        try {
          await Promise.all([...stored.pending].map(request => check(request, version)));
        } finally {
          recoveryTask = undefined;
          notify("recovery");
        }
      })();
    }
    notify("draft");
    const version = historyGeneration;
    await Promise.all([recoveryTask, readHistory()]);
    if (version !== historyGeneration) await readHistory();
  }

  const post = (url, data) => get(url, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data), signal: AbortSignal.timeout(15000) });

  async function attempt(request, retry) {
    if (busy || suspended) return;
    busy = true;
    submissionError = "";
    const life = lifecycle;
    const departed = () => suspended || life !== lifecycle;
    let version = generation;
    let postingMessage = false;
    notify("sending");
    try {
      if (retry) {
        const status = await check(request, version);
        if (departed() || rejectionFor(request) || status === "accepted" || status === "mismatch" ||
            !stored.pending.some(item => item.id === request.id)) return;
      }
      if (request.create) {
        const created = await post(base, { id: request.route.conversationId });
        if (departed()) return;
        if (created.id !== request.route.conversationId) throw new Error("Conversation creation unconfirmed.");
        if (version === generation && belongsHere(request, selection)) {
          select({ id: created.id, automatic: false });
          version = generation;
        }
      }
      postingMessage = true;
      const accepted = request.command ? await post("/api/chief/commands", {
        requestId: request.id, referenceId: request.referenceId, text: request.text, workMode: request.workMode, modelSelection: request.modelSelection,
        scope: request.scope, contextRevision: request.contextRevision, contextAgent: request.contextAgent,
        conversationId: request.route.conversationId ?? null,
        contextConversationId: request.route.contextConversationId ?? null,
      }) : await post(request.route.kind === "automatic" ? `${base}/messages` : `${base}/${encodeURIComponent(request.route.conversationId)}/messages`,
        { id: request.id, text: request.text, workMode: request.workMode, modelSelection: request.modelSelection,
          ...(request.route.kind === "automatic" ? { contextConversationId: request.route.contextConversationId } : {}) });
      if (departed()) return;
      if (!(request.command ? matchesReceipt(request, accepted) : matches(request, accepted))) throw new Error("Message acceptance unconfirmed.");
      confirm(request, accepted, version, retry ? "retry" : "post");
    } catch (error) {
      if (departed()) return;
      if (error.rejection && !retry) {
        if (settle(request, false)) submissionError = error.message;
      } else {
        if (postingMessage && error.rejection) {
          request = makeRequest({ ...request, retryRejection: error.message || "The retry was rejected." });
          unsavedRejections.set(request.id, request.retryRejection);
          commit(() => {});
        }
        const status = await check(request, version);
        if (departed()) return;
        if (!rejectionFor(request) && status !== "accepted" && status !== "mismatch" && stored.pending.some(item => item.id === request.id)) submissionError = error.rejection
          ? `${error.message} The earlier submission is still unconfirmed.`
          : "The message may have been accepted. Check the conversation or retry the same message.";
      }
    } finally {
      if (!departed()) {
        if (historyTask) await historyTask;
        await readHistory();
      }
      busy = false;
      if (!suspended) notify("settled");
    }
  }

  async function submit({ text, workMode, modelSelection, command = false, referenceId, context }) {
    if (busy || suspended || recoveryTask || !text.trim()) return;
    if (referenceId && (!command || !uuid(referenceId) || !selection.id || conversation?.archived || historyError ||
        !conversation?.messages.some(message => message.command?.requestId === referenceId))) return;
    if (!reloadStorage() || stored.pending.length || !referenceId && state.draft !== text) { notify("draft"); return; }
    const origin = selection;
    const create = !origin.automatic && !origin.id;
    const route = origin.automatic && !referenceId ? { kind: "automatic", contextConversationId: origin.id }
      : { kind: "selected", conversationId: origin.id || crypto.randomUUID() };
    const request = makeRequest({ id: crypto.randomUUID(), text, workMode, modelSelection, origin, route, create, command, referenceId, ...context,
      draft: draftKey(origin) });
    if (!commit(next => {
      if (!referenceId) {
        next.drafts[request.draft] = text;
        next.draftModes[request.draft] = workMode;
      }
      next.pending.push(request);
    })) { notify("storage"); return; }
    if (!referenceId) volatileDrafts.delete(request.draft);
    await attempt(request, false);
    return request.id;
  }

  async function recover(id) {
    if (busy || suspended) return;
    if (recoveryTask) await recoveryTask;
    if (busy || suspended || !reloadStorage()) { notify("draft"); return; }
    const request = stored.pending.find(item => item.id === id);
    if (!request) { notify("draft"); return; }
    await attempt(request, true);
  }

  window.addEventListener("beforeunload", suspend);
  window.addEventListener("pagehide", suspend);
  reloadStorage();
  return { state, composer, select, initialize, refresh, restore, loadEarlier: () => readHistory(true), saveDraft, submit, recover };
}
