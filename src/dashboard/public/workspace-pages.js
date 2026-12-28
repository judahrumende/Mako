import { askChief, askDecision, withAsk } from "./command-entry.js";
import { currentChiefOverview } from "./workspace-activity.js";
import { watchVisible as watch } from "./workspace-ui.js";
import { mountThemePicker } from "./workspace-command.js";
import { agentPath, agentSetupEmpty, aud, button, el, get, heading, jobRow, link, primary, proposalPath, quiet, row, rowList, showWorkspacePage, warning, workspaceTabs } from "./workspace-ui.js";
import { action, card, expandable, field, stack, status as badge } from "./workspace-library.js";
import { setNumber } from "./workspace-numbers.js";
import { notify } from "./workspace-notices.js";

export function mountWorkspaceView(root, route, background = false) {
  const watchVisible = read => watch(read, root);

  const [, page = "", agentId, jobId] = route.pathname.split("/");
  const params = route.searchParams;
  const titleFor = label => { if (root.getRootNode() === document) document.title = `${label} · Mako`; };

  const show = (...nodes) => showWorkspacePage(root, ...nodes);

  function attentionRows(agents, pending, proposals = [], decision = false) {
    const rows = agents.filter(agent => agent.attentionCount > 0 || agent.state === "unavailable").map(agent =>
      row({ title: agent.name, subtitle: agent.usageReviewCount ? "Check model charges"
        : agent.needsReview ? "Review a job" : agent.state === "unavailable" ? "Agent status unavailable" : "Check agent setup",
        href: `${agentPath(agent.id)}?tab=${agent.usageReviewCount || agent.needsReview ? "jobs#reviews" : "settings"}`,
        end: badge("Review", "attention") }));
    rows.push(...pending.map(purchase => withAsk(row({
      title: `Purchase from ${purchase.merchant}`,
      subtitle: decision ? el("span", "ws-decision-reason", aud(purchase.amountCents),
        purchase.reason ? el("span", "", purchase.reason) : null) : aud(purchase.amountCents),
      href: `/finance?tab=purchases&agent=${encodeURIComponent(purchase.agent)}`,
      end: badge(decision ? "Review purchase" : "Purchase", "attention"),
    }), askDecision("purchase", purchase.id))));
    rows.push(...proposals.map(proposal => withAsk(row({
      title: `Suggested agent: ${proposal.name}`, subtitle: proposal.needsResolution
        ? "Review what happened to this saved Worker approval."
        : "Review the proposed role, limits and permissions before creation.",
      href: proposalPath(proposal.id), end: proposal.needsResolution ? badge("Needs review", "attention") : badge("Proposal"),
    }), askDecision("proposal", proposal.id))));
    return rows;
  }

  function salesRows(sales) {
    return (sales?.pending ?? []).map(item => withAsk(row({
      title: item.organization, subtitle: item.reason, href: `/jobs/sales?lead=${encodeURIComponent(item.id)}`,
      end: badge("Sales", "attention"),
    }), askDecision("sales", item.id)));
  }

  async function agents() {
    if (params.get("view") === "teams") {
      const [data, roster, { teamDirectory }] = await Promise.all([
        get("/api/businesses").catch(() => null), get("/api/agents").catch(() => null), import("./workspace-agents.js"),
      ]);
      if (data && !data.parent && data.businesses.some(b => b.chief)) {
        const { businessCard } = await import("./coast.js");
        if (root.getRootNode() === document) {
          document.body.classList.remove("ws-agents-workspace");
          document.dispatchEvent(new Event("workspace:teams-ready"));
        }
        titleFor("Agents");
        const teams = data.businesses.filter(b => b.chief);
        const local = teams.find(b => b.origin === "");
        const partial = data.businesses.some(b => b.partial);

        const group = el("section", "coast-teams fleet-directory",
          heading("Agents", partial ? "Some business records are unavailable." : null,
            link("Businesses", "/workspace#businesses", "button button-quiet")));
        const tiles = el("div", "coast-grid");
        if (teams.length > 1 || !local || !roster?.agents.length) {
          tiles.append(...teams.map(b => businessCard(b, data.businesses.indexOf(b), true)));
          group.append(el("div", "ws-section-head", el("h2", "", "Teams"),
            el("span", "ar-meta", partial ? "Partial counts" :
              teams.reduce((n,b) => n + b.working, 0) + " working · " +
              teams.reduce((n,b) => n + b.attention, 0) + " need attention")), tiles);
        }
        if(teams.length>3){
          const controls=el("div","coast-pages");
          const previous=button("‹",()=>turn(-1)),next=button("›",()=>turn(1));
          previous.setAttribute("aria-label","Previous teams");
          next.setAttribute("aria-label","Next teams");
          const page=el("span","");
          page.setAttribute("aria-live","polite");
          controls.append(previous,page,next);
          group.querySelector(".ws-section-head").append(controls);
          let start=0;
          function turn(direction){
            start+=direction*3;
            previous.disabled=start===0;
            next.disabled=start+3>=teams.length;
            page.textContent=(1+start/3)+" / "+Math.ceil(teams.length/3);
            Array.from(tiles.children).forEach((node,i)=>node.hidden=i<start||i>=start+3);
            if(direction&&!matchMedia("(prefers-reduced-motion: reduce)").matches)
              tiles.animate([{opacity:.45,transform:"translateX("+direction*14+"px)"},{opacity:1,transform:"none"}],{duration:200,easing:"ease-out"});
          }
          turn(0);
        }
        let directory = teamDirectory(roster, local);
        group.append(directory);
        const identity = (fleet, businesses) => JSON.stringify([businesses, fleet?.agents.map(a =>
          [a.id, a.name, a.avatar, a.state, a.fresh, a.needsKey, a.attentionCount, a.callsThisMonth, a.monthTokens, a.nextJobAt, a.taskSummary])]);
        let snapshot = identity(roster, data.businesses);
        const notice = el("p", "ws-meta");
        notice.hidden = true;
        group.append(notice);
        watchVisible(async () => {
          try {
            const [latest, fleet] = await Promise.all([get("/api/businesses"), get("/api/agents")]);
            notice.hidden = true;
            const next = identity(fleet, latest.businesses);
            if (next === snapshot) return;
            const current = latest.businesses.filter(b => b.chief);
            if (current.map(b => b.name).join("\n") !== teams.map(b => b.name).join("\n")) {
              notice.replaceChildren(link("Teams changed. Refresh", location.href));
              notice.hidden = false;
              return;
            }
            const filter = [...directory.querySelectorAll(".ar-segments button")].findIndex(item => item.getAttribute("aria-pressed") === "true");
            const input = directory.querySelector("input");
            if (directory.contains(document.activeElement)) return;
            const replacement = teamDirectory(fleet, current.find(b => b.origin === ""));
            const open = new Set([...directory.querySelectorAll("details[open] nav")].map(nav => nav.getAttribute("aria-label")));
            directory.replaceWith(replacement);
            directory = replacement;
            for (const nav of directory.querySelectorAll("details nav")) {
              if (open.has(nav.getAttribute("aria-label"))) nav.closest("details").open = true;
            }
            const search = directory.querySelector("input");
            if (input && search) { search.value = input.value; search.dispatchEvent(new Event("input", {bubbles:true})); }
            if (filter > 0) directory.querySelectorAll(".ar-segments button")[filter]?.click();
            if (tiles.isConnected) {
              const summary = group.querySelector(".ws-section-head .ar-meta");
              summary.textContent = latest.businesses.some(b => b.partial) ? "Partial counts" :
                current.reduce((n,b) => n + b.working, 0) + " working · " + current.reduce((n,b) => n + b.attention, 0) + " need attention";
              current.forEach((b,i) => {
                const tile = businessCard(b, latest.businesses.indexOf(b), true);
                tile.hidden = tiles.children[i].hidden;
                tiles.children[i].replaceWith(tile);
              });
            }
            snapshot = next;
          } catch {
            notice.textContent = "Team refresh unavailable. Showing last confirmed figures.";
            notice.hidden = false;
          }
        });
        show(group);
        const overview = await currentChiefOverview();
        const activity=card(el("div","ws-section-head",el("h2","","Recent local activity"),link("All jobs","/jobs")),
          rowList((overview?.recent??[]).slice(0,3).map(jobRow),overview && !overview.partial?"No finished work yet.":"Activity unavailable."));
        const reviews=card(el("div","ws-section-head",el("h2","","Needs approval"),link("Inbox","/inbox")),
          rowList((overview?.attention??[]).filter(item=>item.href.startsWith("/")&&!item.href.startsWith("//")).slice(0,3)
            .map(item=>row({title:item.title,subtitle:item.action,href:item.href,end:"Review"})),overview && !overview.partial?"No local requests pending.":"Decision status unavailable."));
        group.append(el("div","coast-grid fleet-events",activity,reviews));
        return;
      }
    }
    if (background) return false;
    titleFor("Agents");
    const { mountAgents } = await import("./workspace-agents.js");
    await mountAgents(root);
  }

  let inboxKey;
  function dealRows(data) {
    const inbound = (data?.inbound ?? []).map(item => {
      const message = el("p", "ws-meta"); message.setAttribute("role", "status");
      const response = el("select", "");
      for (const [value, label] of [["clarify", "Ask about the listed scope"], ["scope", "Restate the listed scope and price"]]) {
        const option = el("option", "", label); option.value = value; response.append(option);
      }
      const decide = (label, decision) => {
        const control = action(label, async () => {
          control.disabled = true;
          try {
            await get("/api/inbox/deal-exceptions", { method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ kind: "inbound", id: item.id, account: item.account, revision: item.revision,
                decision, confirmed: true, ...(decision === "revise" ? { response: response.value } : {}) }) });
            inboxKey = undefined; await inbox(control);
          } catch (error) { message.textContent = error.message; control.disabled = false; }
        }, decision === "approve" ? "primary" : "secondary");
        control.disabled = !item.current;
        return control;
      };
      return card(el("details", "ar-stack", el("summary", "", item.buyer + " · " + item.service),
        el("p", "", "Decision by · " + new Date(item.deadline).toLocaleString()),
        el("p", "", "Call brief · " + item.callBrief),
        el("p", "", "Evidence · " + item.evidence.source + " · " + item.evidence.detail),
        el("p", "", item.evidence.reason), link("View fictional sample", item.sample),
        el("p", "", "Recommendation · " + item.recommendation),
        el("p", "", "Consequence · " + item.consequence),
        !item.current ? el("p", "", "This enquiry is no longer eligible for a decision.") : null,
        el("div", "ws-actions", decide("Approve clarification", "approve"), decide("Decline", "decline", !item.current)),
        el("label", "", "Revised response", response), decide("Approve revised response", "revise"), message));
    });
    return [...inbound, ...(data?.exceptions ?? []).map(item => {
      const message = el("p", "ws-meta");
      message.setAttribute("role", "status");
      const price = el("input", "");
      price.type = "number"; price.min = "0.01"; price.step = "0.01";
      price.value = (item.requested.priceCents / 100).toFixed(2);
      const hours = el("input", "");
      hours.type = "number"; hours.min = "1"; hours.step = "1";
      hours.value = String(item.requested.turnaroundHours);
      const currency = el("select", "");
      for (const name of ["AUD", "USD"]) {
        const option = el("option", "", name); option.value = name; currency.append(option);
      }
      currency.value = item.requested.currency;
      const send = async (decision, control) => {
        control.disabled = true;
        try {
          await get("/api/inbox/deal-exceptions", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: item.id, revision: item.revision, decision, confirmed: true,
              ...(decision === "revise" ? { terms: { priceCents: Math.round(Number(price.value) * 100),
                turnaroundHours: Number(hours.value), currency: currency.value } } : {}) }) });
          inboxKey = undefined;
          await inbox(control);
        } catch (error) { message.textContent = error.message; control.disabled = false; }
      };
      const decide = (label, decision, disabled = false) => {
        const control = action(label, () => send(decision, control), decision === "approve" ? "primary" : "secondary");
        control.disabled = disabled;
        return control;
      };
      const details = el("details", "ar-stack",
        el("summary", "", item.buyer + " · " + item.service),
        el("p", "", "Business · " + item.business),
        el("p", "", "Buyer contact · " + item.recipient),
        el("p", "", "Decision by · " + new Date(item.deadline).toLocaleString()),
        el("p", "", "Requested · " + item.requested.currency + " " + (item.requested.priceCents / 100).toFixed(2) +
          " · " + item.requested.turnaroundHours + " hours"),
        item.requested.claims ? el("p", "", "Claim · " + item.requested.claims) : null,
        item.requested.commitments ? el("p", "", "Commitment · " + item.requested.commitments) : null,
        el("p", "", "Evidence · " + item.evidence.source + " · " + item.evidence.detail),
        el("p", "", "Reason · " + item.evidence.reason),
        link("View fictional sample", item.sample),
        el("p", "", "Call brief · " + item.callBrief),
        el("p", "", "Recommendation · " + item.recommendation),
        el("p", "", "Consequence · " + item.consequence),
        !item.current ? el("p", "", "This decision is stale. Request a fresh review.") : null,
        el("div", "ws-actions", decide("Approve terms", "approve", !item.current),
          decide("Decline", "decline", !item.current)),
        el("label", "", "Revised price", price), el("label", "", "Currency", currency),
        el("label", "", "Delivery hours", hours),
        decide("Save revised terms", "revise", !item.current), message);
      return card(details);
    })];
  }

  async function fundingReview(id, retry) {
    const url = "/api/inbox/funding/" + encodeURIComponent(id);
    let item;
    try {
      if (!/^[a-f0-9-]{36}$/.test(id)) throw Error();
      item = await get(url);
    } catch {
      inboxKey = undefined;
      show(heading("Funding review unavailable"), link("Back to Inbox", "/inbox"));
      return;
    }
    const key = JSON.stringify(item);
    if (!retry && key === inboxKey) return;
    inboxKey = key;
    const status = el("p", "ws-meta", item.reason ?? "Only work that needs this funding is on hold. No spending has been approved.");
    status.setAttribute("role", "status");
    const decline = action("Decline request", async () => {
      decline.disabled = true;
      try {
        await get(url + "/decline", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedRevision: item.revision, cancellationId: crypto.randomUUID() }) });
        await fundingReview(id, true);
      } catch (error) {
        status.textContent = error.message;
        decline.disabled = false;
      }
    }, "secondary");
    const chiefLink = entry => "/chief?" + new URLSearchParams({
      chat: entry.conversationId, turn: entry.turnId, operation: entry.operationId,
    });
    const proposal = item.evidence.find(entry => entry.conversationId === item.allocationChat);
    const evidence = item.evidence.map(entry => row({
      title: "View conversation · " + aud(entry.shortfallCents),
      subtitle: new Date(entry.observedAt).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: "Australia/Perth" }) + " AWST",
      href: chiefLink(entry),
    }));
    const active = root.contains(document.activeElement);
    const back = link("Back to Inbox", "/inbox");
    show(heading(item.title, item.action, back),
      card(el("h2", "", item.state === "open" ? "Needs review" : item.state === "resolved" ? "Resolved" : "Declined"),
        status, item.state === "open" ? el("div", "ws-actions", link("Open Pay", "/pay"),
          item.allocationChat ? proposal && link("Review or cancel in Chief", chiefLink(proposal)) : decline) : null),
      card(el("h2", "", "Recent evidence"), rowList(evidence, "No evidence available.")));
    if (active) back.focus({ preventScroll: true });
  }

  async function inbox(retry) {
    titleFor("Inbox");
    if (params.get("group") === "funding" && params.has("review")) return fundingReview(params.get("review"), retry);
    const results = await Promise.allSettled([
      get("/api/agents"), get("/api/purchase-notifications"), get("/api/inbox/proposals"), get("/api/jobs?group=review"), get("/api/sales/attention"), get("/api/inbox/deal-exceptions"), get("/api/inbox/funding"),
    ]);
    const [fleet, purchases, proposals, reviews, sales, exceptions, funding] = results.map(item => item.status === "fulfilled" ? item.value : null);
    const key = JSON.stringify(results.map(item => item.value), (name, value) => name === "checkedAt" ? undefined : value);
    if (!retry && (key === inboxKey || root.contains(document.activeElement))) return;
    inboxKey = key;
    const selectedFilter = params.get("group");
    const filters = [["all", "All"], ["jobs", "Jobs"], ["charges", "Charges"], ["proposals", "Agent proposals"], ["purchases", "Purchases"], ["sales", "Sales"], ["exceptions", "Deal exceptions"]];
    if (funding?.items.length || selectedFilter === "funding") filters.push(["funding", "Funding"]);
    const selected = filters.some(([key]) => key === selectedFilter) ? selectedFilter : "all";
    const contains = key => selected === "all" || selected === key;
    const input = (fleet?.agents ?? []);
    const checkAgents = contains("charges") ? input.filter(agent => agent.usageReviewCount > 0) : [];
    const otherAgents = selected === "all" ? input.filter(agent => !agent.usageReviewCount && !agent.needsReview
      && (agent.attentionCount || agent.state === "unavailable")) : [];
    const groups = [
      ["Model charges", attentionRows(checkAgents, [])],
      ["Jobs to review", contains("jobs") ? (reviews?.jobs ?? []).map(job => withAsk(jobRow(job), askChief("job", job.id, job.agentId))) : []],
      ["Funding", contains("funding") ? (funding?.items ?? []).map(item => row({
        title: item.title, subtitle: item.action, href: item.reviewPath, end: badge("Review", "attention"),
      })) : []],
      ["Purchase decisions", attentionRows([], contains("purchases") ? purchases?.pending ?? [] : [], [], true)],
      ["Deal exceptions", contains("exceptions") ? dealRows(exceptions) : []],
      ["Sales decisions", contains("sales") ? salesRows(sales) : []],
      ["Agent proposals", attentionRows([], [], contains("proposals") ? proposals?.proposals ?? [] : [])],
      ["Agent setup", attentionRows(otherAgents, [])],
    ].filter(([, entries]) => entries.length);
    const sources = ["agent and charge status", "purchase requests", "agent proposals", "job reviews", "sales decisions", "deal exceptions", "funding reviews"];
    const unavailable = sources.filter((_, index) => results[index].status === "rejected");
    if (reviews?.partial.length) unavailable.push("reviews for some agents");
    const outcome = unavailable.length ? warning(`Couldn’t check ${unavailable.join(", ")}. Available records are shown below.`) : null;
    if (outcome) {
      outcome.append(" ", action("Retry inbox", async event => {
        const control = event.currentTarget;
        if (control.getAttribute("aria-disabled") === "true") return;
        control.setAttribute("aria-disabled", "true");
        outcome.firstChild.textContent = "Checking the inbox… ";
        await inbox(control);
      }));
    }
    const empty = {
      all: "You’re caught up in this view.",
      jobs: "No jobs need review.",
      charges: "No model charges need review.",
      proposals: "No agent proposals to review.",
      purchases: "No purchase requests to review.",
      sales: "No sales decisions to review.",
      exceptions: "No deal exceptions to review.",
      funding: "No funding requests to review.",
    };
    const heldFocus = retry && document.activeElement === retry;
    if (fleet?.agents.length === 0 && !groups.length && !outcome) {
      show(heading("Inbox"), agentSetupEmpty({ centered: true }));
      if (heldFocus) root.querySelector(".ws-agent-empty a").focus({ preventScroll: true });
      return;
    }
    const decisionList = entries => {
      const list = rowList(entries, outcome ? "No items available in this view." : empty[selected]);
      list.classList.add("ws-decision-list");
      return list;
    };
    show(heading("Inbox"),
      workspaceTabs("Inbox filters", filters.map(([id, label]) => [id, label, id === "all" ? "/inbox" : `/inbox?group=${id}`]), selected),
      outcome,
      groups.length && selected === "all"
        ? stack(...groups.map(([label, entries]) => card(el("h2", "", label), decisionList(entries))))
        : decisionList(groups.flatMap(([, entries]) => entries)),
      reviews?.next && contains("jobs") ? el("div", "ws-actions", link("See all job reviews", "/jobs?group=review")) : null);
    if (heldFocus) (outcome?.querySelector("button") ?? root.querySelector("[aria-current]")).focus({ preventScroll: true });
  }

  async function settings() {
    titleFor("Settings");
    const fleet = await get("/api/agents").catch(() => null);
    const status = el("p", "", "Checking job availability…");
    status.setAttribute("role", "status");
    const check = action("Check again", refresh);
    let checking = false;
    const chatStatus = el("p", "ws-meta", "Checking ChatGPT…");
    const apiStatus = el("p", "ws-meta", "Checking OpenAI API…");
    apiStatus.id = "settings-openai-status";
    chatStatus.setAttribute("role", "status");
    apiStatus.setAttribute("role", "status");
    const chatConnect = button("Connect ChatGPT", async () => {
      chatConnect.disabled = true;
      try {
        const result = await get("/api/chatgpt/sign-in", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ returnPath: "/settings#connections" }) });
        location.assign(result.url);
      } catch (error) {
        chatStatus.textContent = error.message;
        chatConnect.disabled = false;
      }
    }, primary);
    const manage = link("Manage ChatGPT usage", "https://chatgpt.com/settings/usage");
    manage.target = "_blank"; manage.rel = "noopener noreferrer";
    const createKey = link("Create OpenAI API key", "https://platform.openai.com/api-keys");
    createKey.target = "_blank"; createKey.rel = "noopener noreferrer";
    const keyField = field("OpenAI API key", { type: "password" });
    const apiKey = keyField.querySelector("input");
    apiKey.id = "settings-openai-key";
    apiKey.maxLength = 4096; apiKey.autocomplete = "off"; apiKey.spellcheck = false;
    apiKey.setAttribute("aria-describedby", apiStatus.id);
    const apiSave = button("Check and save API key", async () => {
      if (!apiKey.value.trim()) { apiKey.focus(); return; }
      apiSave.disabled = true;
      apiStatus.textContent = "Checking GPT-6 Luna access…";
      try {
        await get("/api/openai", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: apiKey.value }) });
        apiKey.value = "";
        apiStatus.textContent = "GPT-6 Luna access checked.";
        apiSave.textContent = "Check and replace API key";
        notify({ id: "settings-openai", kind: "success", message: "API key saved." });
        await refresh();
      } catch (error) {
        apiStatus.textContent = error.message;
        notify({ id: "settings-openai", kind: "error", message: "Couldn’t save API key." });
      }
      finally { apiSave.disabled = false; }
    }, primary);
    addEventListener("pagehide", () => { apiKey.value = ""; });
    const connectedCount = el("span", "", "Checking…");
    const connections = el("div", "ws-stack-small",
      el("p", "ws-meta", "AI connections ready: ", connectedCount, " of 2"),
      el("h3", "", "ChatGPT plan"),
      el("p", "", "Text replies use your plan. Turn off extra credit purchases to stay within your allowance."),
      chatStatus, el("div", "ws-actions", chatConnect, manage),
      el("h3", "", "OpenAI API · GPT-6 Luna"),
      el("p", "", "Required for authorized work and automatic jobs. The default limit is US$10 per agent per UTC calendar month and US$0.02 per request. Approved lower limits still apply."),
      apiStatus, el("div", "ws-field-row", keyField),
      el("div", "ws-actions", apiSave, createKey),
      el("p", "ws-meta", "Connecting a key does not change approved spending limits."),
      link("View agent settings", "/agents"));
    const refreshConnections = async () => {
      const [chat, api] = await Promise.all([get("/api/chatgpt").catch(() => null), get("/api/openai").catch(() => null)]);
      setNumber(connectedCount, chat && api && !chat.fixture ? [chat, api].filter(item => item.connected).length : null);
      chatStatus.textContent = !chat ? "Couldn’t check ChatGPT." : chat.fixture ? "ChatGPT is disabled in fixture mode." : chat.connected
        ? `Connected as ${chat.email}${chat.model ? ` · ${chat.model}` : " · No eligible model"}` : "Not connected";
      chatConnect.textContent = chat?.connected ? "Reconnect ChatGPT" : "Connect ChatGPT";
      chatConnect.disabled = !chat || chat.fixture;
      apiStatus.textContent = !api ? "Couldn’t check OpenAI API." : chat?.fixture ? "OpenAI API is disabled in fixture mode."
        : api.connected ? "GPT-6 Luna access checked." : "Not connected. Connect to run jobs.";
      apiSave.disabled = !api || Boolean(chat?.fixture);
      apiSave.textContent = api?.connected ? "Check and replace API key" : "Check and save API key";
      apiKey.disabled = apiSave.disabled;
    };
    chatConnect.disabled = apiSave.disabled = apiKey.disabled = true;

    async function refresh() {
      if (checking) return;
      checking = true;
      check.setAttribute("aria-disabled", "true");
      status.textContent = "Checking job availability…";
      const [readiness] = await Promise.all([get("/api/workspace-readiness").catch(() => null), refreshConnections()]);
      status.textContent = readiness?.mode === "real" ? "Jobs enabled. AI usage may cost money."
        : readiness?.mode === "fixture" ? "This workspace uses a test fixture for jobs."
        : readiness?.mode === "off" ? "Jobs are turned off." : "Couldn’t check job availability.";
      checking = false;
      check.removeAttribute("aria-disabled");
    }

    const runtimeStatus = el("p", "ws-meta", "Checking runtime heartbeat…");
    runtimeStatus.setAttribute("role", "status");
    const runtimeFields = new Map();
    const runtimeFact = (name, key) => {
      const value = el("dd", "", "Checking…");
      runtimeFields.set(key, value);
      return el("div", "ws-runtime-fact", el("dt", "", name), value);
    };
    const runtimeDetails = el("dl", "ws-runtime-facts",
      runtimeFact("Evidence source", "source"),
      runtimeFact("Current runtime", "state"),
      runtimeFact("Current activity", "activity"),
      runtimeFact("Host identity", "host"),
      runtimeFact("Runtime instance", "runtimeId"),
      runtimeFact("Writer generation reported", "generation"),
      runtimeFact("Last heartbeat", "heartbeat"),
      runtimeFact("Last confirmed Job", "action"));
    let runtimeReadBusy = false;
    let runtimeFreshnessTimer;
    let lastRuntimeRead;
    function setRuntimeFact(key, content) {
      const target = runtimeFields.get(key);
      target.replaceChildren(content instanceof Node ? content : document.createTextNode(content));
    }
    async function refreshRuntime() {
      if (runtimeReadBusy || document.hidden || root.getRootNode() !== document) return;
      runtimeReadBusy = true;
      try {
        const data = await get("/api/runtime/status");
        lastRuntimeRead = data;
        clearTimeout(runtimeFreshnessTimer);
        const observation = data.observation;
        const age = Number.isSafeInteger(observation?.observedAt) ? Date.now() - observation.observedAt : null;
        const fresh = data.state === "fresh" && age !== null && age >= 0 && age < 60_000;
        const stale = data.state === "stale" || age !== null && age >= 60_000;
        const fixture = observation?.source === "fixture";
        runtimeStatus.textContent = fresh
          ? fixture ? "Fixture observation. This is not live host proof."
            : "Dashboard process responding. Heartbeat is checked every 15 seconds and becomes stale after 60 seconds."
          : stale ? "Heartbeat stale. Current activity is unknown."
            : data.reason ?? "Runtime observation unavailable.";
        setRuntimeFact("source", fixture ? "Fixture evidence · not live host proof"
          : observation?.source === "process" ? "Local process observation" : "Unavailable");
        setRuntimeFact("state", fresh ? "Responding" : stale ? "Stale" : "Unavailable");
        setRuntimeFact("activity", fresh ? fixture ? "Reported by fixture" : "Reported by the local process" : "Unknown");
        setRuntimeFact("host", observation?.hostIdentity ?? "Unavailable");
        setRuntimeFact("runtimeId", observation?.runtimeId ?? "Unavailable");
        setRuntimeFact("generation", observation?.writerGeneration ?? "Not reported");
        setRuntimeFact("heartbeat", Number.isSafeInteger(observation?.observedAt)
          ? new Date(observation.observedAt).toLocaleString() : "Unavailable");
        const action = observation?.lastConfirmedAction;
        setRuntimeFact("action", action
          ? link(`${action.jobId} · ${new Date(action.confirmedAt).toLocaleString()}`, `/jobs/${encodeURIComponent(action.agentId)}/${encodeURIComponent(action.jobId)}`)
          : observation?.lastActionState === "unavailable" ? "Latest Job record unavailable" : "No completed Job result recorded");
        if (observation?.lastActionState === "unavailable" && action) {
          runtimeStatus.textContent += " Latest Job record check is unavailable; the previous confirmed result is retained.";
        }
        if (fresh && observation?.observedAt) {
          const remaining = observation.observedAt + 60_000 - Date.now();
          if (remaining > 0) runtimeFreshnessTimer = setTimeout(() => {
            runtimeStatus.textContent = "Heartbeat stale. Current activity is unknown.";
            setRuntimeFact("state", "Stale");
            setRuntimeFact("activity", "Unknown");
          }, remaining);
        }
      } catch {
        clearTimeout(runtimeFreshnessTimer);
        runtimeStatus.textContent = "Couldn’t refresh runtime status. Showing the last received observation.";
        setRuntimeFact("state", "Unavailable");
        setRuntimeFact("activity", "Unknown");
        if (!lastRuntimeRead) {
          for (const key of runtimeFields.keys()) setRuntimeFact(key, "Unavailable");
        }
      } finally {
        runtimeReadBusy = false;
      }
    }
    const runtimePoll = setInterval(refreshRuntime, 15_000);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) clearTimeout(runtimeFreshnessTimer);
      else void refreshRuntime();
    });
    root.closest("main")?.addEventListener("workspace:activate", refreshRuntime);
    addEventListener("pagehide", () => clearInterval(runtimePoll), { once: true });

    const themeOptions = el("div", "ws-theme-picker");
    const themeError = el("p", "ws-meta", "Allow browser storage to save your theme.");
    themeError.hidden = true;
    mountThemePicker(themeOptions, () => window.archipelagoTheme.preference, value => {
      const saved = window.archipelagoTheme.setPreference(value);
      themeError.hidden = saved;
      if (!saved) notify({ id: "settings-theme", kind: "error", message: "Couldn’t save theme." });
      return saved;
    });
    const groups = [
      ["appearance", "Appearance", el("p", "", "Applies to this browser only."), themeOptions, themeError],
      ["runtime", "Runtime", runtimeStatus, runtimeDetails,
        el("p", "ws-meta", "This reports the local dashboard process and saved Job results. It does not verify a hosted cutover, single-writer enforcement, fencing, or takeover. Worker signals and signed host probes use separate observations.")],
      ["availability", "Job availability", status, el("div", "ws-actions", link("How to enable jobs", "/help#runtime"), check)],
      ["connections", "Agent connections", connections, fleet?.agents.length === 0 ? agentSetupEmpty() : null],
      ["help", "Help", link("Open help", "/help")],
      ["commercial", "Commercial operations", (await import("./commercial-operation.js")).operationPanel()],
      ["rehearsal", "Private rehearsal", el("p", "", "Follow a fictional order from quote to payout."), link("Rehearse a sale", "/rehearsal"), link("Open portfolio lab", "/portfolio")],
      ["owner-checkout", "Owner checkout demo", el("p", "", "Fictional cards only. No charge or subscription."), link("Open checkout demo", "/settings/owner-checkout")],
      ["classic", "Classic dashboard", el("p", "", "Office and portfolio views."), link("Open classic dashboard", "/classic")],
    ];
    const settingsNav = el("nav", "ws-settings-nav", ...groups.map(([id, label]) => link(label, `#${id}`)));
    settingsNav.setAttribute("aria-label", "Settings sections");
    const content = el("div", "ws-settings-content", ...groups.map(([id, label, ...children]) => {
      const group = card(el("h2", "", label), ...children);
      group.classList.add("ws-settings-section");
      group.id = id;
      return group;
    }));
    show(heading("Settings"), el("div", "ws-settings-layout", settingsNav, content), link("Private storefront design previews", "/storefront-designs"));
    if (location.hash === "#runtime") requestAnimationFrame(() => document.getElementById("runtime")?.scrollIntoView());
    void refreshRuntime();
    await refresh();
    watchVisible(() => { if (!checking && !apiSave.disabled && !chatConnect.disabled) return refreshConnections(); });
  }

  function help() {
    titleFor("Help");
    const topics = [
      ["setup", "Set up your Chief of Staff", "Connect ChatGPT and the OpenAI API. Set your budget, then review tools and payment details.", "/agents/new/chief-of-staff", "Open Chief of Staff setup"],
      ["jobs", "How work runs", "The Chief of Staff coordinates approved work and Workers. Check Home for results. Work can continue with this tab closed if your Mac stays awake and connected.", "/chief", "Open Chief of Staff"],
      ["waiting", "Why work is waiting", "Queued jobs are waiting to start. Scheduled jobs run later. For unconfirmed jobs, check activity before retrying.", "/workspace", "Open Home"],
      ["connection", "Check a model connection", "ChatGPT handles replies. Automatic jobs require the capped OpenAI API.", "/settings#connections", "Open connections"],
      ["runtime", "When work uses paid access", "Real jobs and model tests can cost money. Manage limits in the agent’s Money tab.", "/settings", "Check availability"],
      ["reviews", "Review a decision", "Open the original record from Home before approving. Paid reports require confirmed bank settlement.", "/workspace", "Open Home"],
      ["offline", "The dashboard won’t open", "Open Setup Help.html beside Start Mako.command. Follow the offline instructions to check the launcher, then reopen Mako.", null, null],
    ];
    show(heading("Help"),
      link("Explore Mako", "/landing"),
      el("div", "ws-stack ws-prose ws-help-list", ...[
        ["Setup and operations", ["setup", "jobs", "waiting"]],
        ["Connection, approvals and recovery", ["connection", "runtime", "reviews", "offline"]],
      ].map(([group, ids]) => card(el("h2", "", group), ...ids.map(id => {
        const [, label, copy, href, action] = topics.find(topic => topic[0] === id);
        const topic = expandable(label, el("p", "", copy), href ? link(action, href) : null);
        topic.id = id;
        return topic;
      })))));
    function revealTopic() {
      if (root.getRootNode() !== document || location.pathname !== "/help") return;
      const topic = document.getElementById(location.hash.slice(1));
      if (!topic?.matches(".ws-help-list ui-collapsible")) return;
      topic.open = true;
      topic.scrollIntoView({block: "nearest"});
    }
    window.addEventListener("hashchange", revealTopic);
    revealTopic();
  }

  async function load() {
    try {
      if (page === "" || page === "workspace") {
        if (route.hash === "#agents") return location.replace("/agents");
        if (route.hash === "#revenue-goals") return location.replace("/finance?tab=goals");
        titleFor("Home");
        const { mountHome } = await import("./workspace-home.js");
        await mountHome(root, params);
      }
      else if (page === "agents") return await agents();
      else if (page === "jobs") {
        const { mountJobs, mountJobDetail } = await import("./workspace-job-pages.js");
        if (jobId) await mountJobDetail(root, agentId, jobId);
        else await mountJobs(root, params);
      }
      else if (page === "inbox") { await inbox(); watchVisible(inbox); }
      else if (page === "settings") await settings();
      else if (page === "help") help();
    } catch {
      show(heading("Couldn’t load this page", "Check that Mako is running, then try again."),
        action("Try again", load));
    }
  }
  return load();
}

if (document.querySelector('script[src="/workspace-pages.js"]')) {
  void mountWorkspaceView(document.getElementById("workspace-view"), new URL(location.href));
}
