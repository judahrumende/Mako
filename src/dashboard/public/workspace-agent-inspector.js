import { agentPath, fileWorkPath, jobEvidenceNotices, localTime } from "./workspace-ui.js";
import { icon as ph, meta, status as evidenceStatus } from "./workspace-library.js";
import { profileUrl } from "./profile-navigation.js";
import { braveConnectionDetails, braveConnectionPath, gmailConnectionDetails, gmailConnectionPath } from "./workspace-connectors.js";
import { createChatPages } from "./workspace-chat-pages.js";

export function renderAgentInspector(state) {
  const {
    selected, renderScope, workContext, contextSnapshot, key, link,
    identityAvatar, runId, conversationView, el, agentLabel, meta,
    refreshChildren, identity, profileControl, empty, mark, title, route,
    stateLabels, group, jobRow, reviewRows, sourceButton, researchSources, verified,
    businessSources, overview, stale, attemptLabel,
    results, research, researchRow, mailRow, detail, providerLabel,
    chatsFor, renderInspector, activeWork, chatAction, files,
    chips, detailStale, currentContext, inspectorBody, connections, connectionError, workerChats, workerChatsError,
  } = state;
  let { chatPages, requestedFile } = state;
  if (!selected) return state;
  renderScope();
  const { work } = workContext();
  const snapshot = contextSnapshot();
  const data = snapshot?.data;
  const unavailable = snapshot?.error || data?.available === false;
  const evidenceUnavailable = category => unavailable || data?.evidenceAvailability?.[category] === "unavailable";
  const evidenceNotices = category => jobEvidenceNotices(data ?? {}, [category]);
  const notApplicable = category => data?.evidenceAvailability?.[category] === "not-applicable";
  const profile = key(link(identityAvatar(selected), profileUrl(selected.id, !runId && conversationView), "agents-profile-link"), "agent-profile");
  profile.dataset.profileKey = "inspector";
  profile.append(el("span", "agents-bot-copy", el("strong", "agents-truncate", selected.name), meta(agentLabel(selected))));
  profile.title = "View profile";
  refreshChildren(identity, [
    profile,
    profileControl,
    key(link(ph("gear"), agentPath(selected.id), "agents-mini-action"), "agent-settings"),
  ].filter(Boolean));
  identity.querySelector('[data-agents-key="agent-settings"]').setAttribute("aria-label", "Agent details");
  const detailLink = (label, suffix) => key(link(label, `${agentPath(selected.id)}${suffix}`, "agents-task-row"), suffix);
  const fallback = unavailable ? "Status unavailable." : !data ? "Checking work context…" : "Nothing recorded.";
  const attentionPartial = data?.decisionUnavailable.length || (!work && (detailStale || !detail));
  const pending = (data?.pendingMessages ?? []).map(message => {
    const state = message.dispatchError ? "attention" : data.pauseReason ? "blocked" : "queued";
    const row = key(link(el("span", "", mark(state),
      el("span", "agents-truncate", title(message)), meta(stateLabels[state])),
      route(selected.id, { chat: message.conversationId }), "agents-task-row"), `message-${message.id}`);
    row.title = message.dispatchError || data.pauseReason || "Message accepted; no job recorded yet.";
    return { failed: Boolean(message.dispatchError), node: row };
  });
  const jobGroup = (name, extra = []) => {
    const entry = data?.groups.find(group => group.name === name);
    const group = { review: "review", active: "active", planned: "all", closed: "finished" }[name];
    return [...(entry?.jobs.map(job => jobRow(job)) ?? []), ...extra,
      ...(entry?.count > entry?.jobs.length ? [key(link(`View agent job history · ${entry.count - entry.jobs.length} more ${work ? "in this context" : "jobs"}`,
        `/jobs?agent=${encodeURIComponent(selected.id)}&group=${group}`, "agents-task-row"), `more-${name}`)] : [])];
  };
  const workGroup = (label, rows) => rows.length || unavailable || !data ? group(label, rows, fallback) : null;
  let content;
  switch (currentContext) {
    case "Sources": content = [
      ...evidenceNotices("sources").map(empty),
      group("Discovered", [
        ...researchSources().filter(source => !verified(source)).map(source => sourceButton(source)),
      ], evidenceUnavailable("sources") || !data
        ? "Source status unavailable." : notApplicable("sources") ? "Source evidence does not apply to this work."
          : researchSources().length ? "All recorded sources have been read." : work ? "No sources linked to this work." : "No sources recorded."),
      ...(!work && selected.id === "chief-of-staff" ? [group("Historical business discovery", businessSources().map(source => sourceButton(source)),
        overview?.searchUnavailable || stale ? "Business discovery status unavailable." : "No business discovery results recorded.")] : []),
      ...(work && selected.id === "chief-of-staff" ? [empty("For earlier discoveries without linked work, select All agent work.")] : []),
      group("Verified reads", researchSources().filter(verified).map(source => sourceButton(source)),
        evidenceUnavailable("sources") || !data ? "Source status unavailable." : notApplicable("sources") ? "Page reads do not apply to this work." : "No verified page reads recorded."),
      ...(data?.sourceEvidence?.unassociated.length ? [group("Unassociated access attempts", data.sourceEvidence.unassociated.map(attempt =>
        key(el("div", "agents-research-row", meta(attemptLabel(attempt)), meta(attempt.detail),
          link("View originating job", route(attempt.agentId, { run: attempt.jobId }), "agents-task-row")), `source-attempt-${attempt.id}`)), "")] : []),
      ...evidenceNotices("files").map(empty),
      group("File inputs read", (data?.files ?? []).filter(file => file.operation === "read_file").map(file =>
        key(link(el("div", "agents-bot-copy", el("strong", "agents-file-path", file.path),
          meta(`Read in recorded job · ${localTime(file.at)} · Current contents checked on open`)),
        fileWorkPath(file), "agents-task-row"), `input-${file.jobId}-${file.path}`)),
      evidenceUnavailable("files") || !data ? "File input records unavailable." : notApplicable("files") ? "File evidence does not apply to this work." : "No file reads recorded in this context."),
      group("Generated results", results(), unavailable || !data ? fallback : "No generated results recorded."),
    ]; break;
    case "Connectors": {
      content = [...evidenceNotices("research").map(empty), group("Ordinary research usage", research().map(researchRow),
        evidenceUnavailable("research") || !data ? "Research usage unavailable." : notApplicable("research") ? "Research does not apply to this work." : "No research requests recorded in this context."),
        ...evidenceNotices("mail").map(empty),
        group("Gmail usage", (data?.mail ?? []).map(mailRow),
          evidenceUnavailable("mail") || !data ? "Mail usage unavailable." : notApplicable("mail") ? "Gmail does not apply to this work." : "No Gmail work recorded in this context."),
        empty("Fleet-wide connection settings."),
        ...(detail?.credentials ?? []).map(item => el("div", "agents-task-row",
        ph("plug"), providerLabel(item.provider), meta(item.configured ? "Configured" : "Not configured")))];
      if (connections) {
        content.push(key(el("div", "ws-stack-small", ...braveConnectionDetails(connections.brave, connectionError),
          link("Manage shared Brave Search", braveConnectionPath, "agents-task-row")), "brave-connection"));
        content.push(key(el("div", "ws-stack-small", ...gmailConnectionDetails(connections.gmail, connectionError),
          link("Manage shared Gmail", gmailConnectionPath, "agents-task-row")), "gmail-connection"));
        if (selected.id === "chief-of-staff") {
          content.push(link(el("span", "agents-truncate", ph("plug"), " Business tools"),
            "/jobs/sales#sales-connections", "agents-task-row"));
          content.at(-1).append(meta(connections.business.configured ? "Configured" : "Not configured"));
        }
      } else content.push(empty(connectionError ? "Shared connection status unavailable." : "Checking shared connections…"),
        link("Manage shared Brave Search", braveConnectionPath, "agents-task-row"),
        link("Manage shared Gmail", gmailConnectionPath, "agents-task-row"));
      if (connectionError && connections) content.push(empty("Last confirmed connection records. Current status unavailable."));
      content.push(detailLink("Manage inference connections", "?tab=settings"));
      if (!detail || detailStale) content.push(empty(detail ? "Last confirmed inference connection records. Current status unconfirmed." : "Inference connection status unavailable."));
      break;
    }
    case "Chats": {
      const records = chatsFor(selected);
      const chatUnavailable = selected.id === "chief-of-staff" ? !overview || overview.stale || overview.conversationsUnavailable : !workerChats || workerChatsError;
      if (!chatPages) chatPages = createChatPages(
        selected.id === "chief-of-staff" ? "/api/chief/conversations" : `/api/agents/${encodeURIComponent(selected.id)}/conversations`, renderInspector);
      if (!chatUnavailable) chatPages.update(records);
      const allChats = [...chatPages.page(false).rows, ...chatPages.page(true).rows];
      const chats = work ? (data?.conversation ? [allChats.find(chat => chat.id === data.conversation.id) ?? data.conversation] : []) : allChats;
      content = [
        ...chats.map(chat => {
          const row = key(link(el("div", "agents-bot-copy", el("strong", "agents-truncate", chat.title),
            meta(`${chat.origin === "owner" ? "Owner" : chat.origin === "delegation" ? "Chief of Staff" : "Origin unavailable"} · ${localTime(chat.updatedAt)}${chat.archived ? " · Archived" : ""}`)),
            route(selected.id, { chat: chat.id }), "agents-task-row agents-chat-row"), `chat-${chat.id}`);
          if (activeWork()?.kind === "conversation" && activeWork().id === chat.id) row.setAttribute("aria-current", "location");
          return row;
        }),
        ...(chats.length ? [] : [empty(chatUnavailable || unavailable || (work && !data) ? "Chat status unavailable." : work ? "No conversation linked to this work." : "No conversations yet.")]),
        ...(chats.length && chatUnavailable ? [empty("Last confirmed conversations. Current status unconfirmed.")] : []),
        ...(work ? [chatAction("View all chats", "all-chats")] : [false, true].flatMap(archived => {
          const page = chatPages.page(archived);
          const more = chatAction(page.loading ? "Loading older chats…" : archived ? "Load older archived chats" : "Load older chats", `older-chats-${archived}`);
          more.disabled = page.loading;
          return [page.error ? empty(page.error) : null, page.next ? more : null].filter(Boolean);
        })),
      ];
      break;
    }
    case "Files": {
      const pendingOutput = data?.groups.some(item => ["active", "planned"].includes(item.name) && item.count > 0)
        || data?.pendingMessages.some(item => !item.dispatchError);
      const linkedFile = requestedFile && work?.kind === "job" && data && !unavailable;
      const exactFile = linkedFile && data.files?.some(file => file.path === requestedFile && file.jobId === work.id && ["write_file", "read_file"].includes(file.operation));
      const fileRecords = data?.files;
      files.update(selected.id, work, evidenceUnavailable("files") && !fileRecords?.length ? undefined : fileRecords,
        work ? evidenceUnavailable("files") && !fileRecords?.length ? "File provenance unavailable for selected work."
        : !data ? "Checking file provenance…"
        : fileRecords?.length ? null
        : notApplicable("files") ? "File provenance does not apply to this work."
        : pendingOutput ? "Work is pending. No linked file output has been recorded."
        : "No file provenance was recorded for this work." : null, exactFile ? requestedFile : null);
      content = [
        ...evidenceNotices("files").map(empty),
        ...(linkedFile && !exactFile ? [empty("File reference unavailable for this job.")] : []),
        files.element,
        ...(selected.id === "chief-of-staff" ? [...evidenceNotices("delegatedOutputs").map(empty), group("Delegated Worker outputs", (data?.delegatedOutputs ?? []).map(output =>
          key(el("div", "agents-research-row",
            el("strong", "", output.workerName),
            ...(output.files.length ? [meta(output.status === "unavailable" || data.staleEvidence?.includes("delegatedOutputs")
              ? "Last confirmed writes · Current references unavailable" : "Recorded writes · Contents verified when opened"),
              ...output.files.map(file => el("div", "agents-file-path", link(file.path, fileWorkPath(file))))] :
              [empty(output.status === "unavailable" ? "Output references unavailable."
                : output.status === "restricted" ? "Output references are not authorized." : "No output file recorded.")]),
            output.workerConversationId ? link("View Worker conversation", route(output.workerId, { chat: output.workerConversationId }), "ws-link") : null),
          `delegated-files-${output.delegationId}`)),
        evidenceUnavailable("delegatedOutputs") || !data ? "Delegated output references unavailable." :
          notApplicable("delegatedOutputs") ? "Delegated output evidence does not apply to this work." : "No delegated output references recorded.")] : []),
        group("Recorded results (not files)", results(), unavailable || !data ? fallback : "No generated results recorded.")];
      if (exactFile) requestedFile = null;
      break;
    }
    default: {
      const activity = [workGroup("Needs you", jobGroup("review", [
        ...pending.filter(item => item.failed).map(item => item.node), ...reviewRows(work, data),
        ...(attentionPartial ? [empty("Some decision records unavailable.")] : []), ...evidenceNotices("chargeReviews").map(empty),
        ...(notApplicable("chargeReviews") ? [empty("No model charge reviews available for this work.")] : []),
      ])),
      workGroup("In progress", jobGroup("active")),
      workGroup("Planned", jobGroup("planned", pending.filter(item => !item.failed).map(item => item.node))),
      workGroup("Closed", jobGroup("closed"))].filter(Boolean);
      content = [
      ...(activity.length ? activity : [empty("No activity yet.")]),
      ...evidenceNotices("schedules").map(empty),
      group("Automations", (data?.schedules ?? []).map(item => {
        const row = key(el("div", "agents-task-row", el("span", "agents-truncate", title(item))), `schedule-${item.id}`);
        row.prepend(ph("calendar-dots"));
        row.append(meta(`${item.enabled ? data.pauseReason ? "Dispatch paused" : `Due ${new Date(item.nextDueAt).toLocaleDateString()}` : "Paused"}${data.staleEvidence?.includes("schedules") ? " · Last confirmed" : ""}`));
        row.title = `${item.id} · ${item.enabled ? `Next due ${localTime(item.nextDueAt)}${data.pauseReason ? ` · ${data.pauseReason}` : ""}` : "Schedule paused"}`;
        return row;
      }), evidenceUnavailable("schedules") || !data ? "Schedule records unavailable." : notApplicable("schedules") ? "Schedules do not apply to this work." :
        work ? "No recurring jobs linked to this work." : "No recurring jobs scheduled.")]; break;
    }
  }
  refreshChildren(inspectorBody, [
    snapshot?.error ? empty(`Current status unconfirmed.${data ? ` Last checked ${localTime(data.checkedAt)}.` : ""}`) : null,
    data?.available === false ? empty("Selected work is unavailable.") : null,
    !data && !snapshot?.error ? empty("Checking work context…") : null,
    data?.historicalPartial ? empty("Some historical completion times were not recorded.") : null,
    ...content,
  ].filter(Boolean));
  if (chips) refreshChildren(chips, !activeWork() && businessSources().length ? [meta("Historical business discovery · Read unverified"), ...businessSources().slice(0, 3).map(source => sourceButton(source, true))] : []);
  return { chatPages, requestedFile };
}
