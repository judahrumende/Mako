import { createChatView } from "./chat.js";
import { dateLabel } from "./finance.js";
import { agentStatus, loadDemoPortfolio, money, saveAgentStatus } from "./demo-workspaces.js";

const agentIcon = `
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d="m3 12 9-7 9 7M6 10v9h12v-9m-8 9v-5h4v5"/>
  </svg>`;

let agent;
let toastTimer;

const $ = (selector) => document.querySelector(selector);
const chat = createChatView(() => agent, money);

const islandArtwork = {
  tidepool: "/art/island-tidepool.png",
  fieldnotes: "/art/island-fieldnotes.png",
  quietcurrent: "/art/island-quietcurrent.png",
};

function renderIsland(islandSlots) {
  $("#island-art").src = islandArtwork[agent.id] ?? islandArtwork.quietcurrent;
  const landmarks = agent.landmarks.map((landmark) => {
    const slot = islandSlots[landmark.slot];
    const image = document.createElement("img");
    image.className = `landmark ${landmark.assetKey}`;
    image.src = `/art/${landmark.assetKey}.webp`;
    image.alt = "";
    image.style.left = `${50 + slot.x * 3}%`;
    image.style.top = `${24 + slot.y * 3}%`;
    return image;
  });
  $("#map-landmarks").replaceChildren(...landmarks.sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top)));
}

function renderDetail() {
  const panel = $("#agent-detail");
  const net = agent.earnedCents - agent.spentCents;
  const remaining = Math.max(0, agent.budgetCents - agent.spentCents);
  const usage = agent.budgetCents === 0 ? 0 : Math.min(100, agent.spentCents / agent.budgetCents * 100);

  panel.innerHTML = `
    <div class="detail-top">
      <span class="detail-avatar">${agentIcon}</span>
      <div class="detail-title"><h2></h2><p></p></div>
      <span class="state-pill"></span>
    </div>
    <p class="project-summary"></p>
    <div class="detail-metrics" aria-label="Selected demo workspace finances">
      <div class="detail-metric"><span>Revenue</span><strong class="earned"></strong></div>
      <div class="detail-metric"><span>Spent</span><strong class="spent negative"></strong></div>
      <div class="detail-metric net"><span>Profit</span><strong class="net-value"></strong></div>
    </div>
    <div class="budget-row">
      <div class="budget-labels"><span>Demo spend</span><strong class="budget-amount"></strong></div>
      <div class="budget-track" role="meter" aria-label="Demo budget used" aria-valuemin="0" aria-valuemax="100"><div class="budget-fill"></div></div>
      <p class="budget-footnote"></p>
    </div>
    <div class="detail-project">
      <h3>Current project</h3>
      <p class="project-copy"></p>
      <div class="task-line"><span class="task-label">Next step</span><span class="next-step"></span></div>
      <details class="sample-work" hidden><summary>Preview demo work</summary><p></p></details>
    </div>
    <div class="detail-landmarks" hidden><h3>Island landmarks</h3><ul></ul></div>
    <div class="detail-footer">
      <span class="detail-active"></span>
      <button class="button button-quiet pause-button" type="button"></button>
    </div>`;

  panel.querySelector(".detail-title h2").textContent = agent.name;
  panel.querySelector(".detail-title p").textContent = agent.focus;
  const pill = panel.querySelector(".state-pill");
  pill.dataset.state = agent.state;
  pill.textContent = agentStatus[agent.state];
  panel.querySelector(".project-summary").textContent = agent.project;
  panel.querySelector(".earned").textContent = money(agent.earnedCents);
  panel.querySelector(".spent").textContent = money(agent.spentCents);
  const netValue = panel.querySelector(".net-value");
  netValue.textContent = money(net);
  netValue.classList.add(net >= 0 ? "positive" : "negative");
  panel.querySelector(".budget-amount").textContent = `${money(agent.spentCents)} of ${money(agent.budgetCents)}`;
  const meter = panel.querySelector(".budget-track");
  meter.setAttribute("aria-valuenow", String(Math.round(usage)));
  panel.querySelector(".budget-fill").style.width = `${usage}%`;
  panel.querySelector(".budget-footnote").textContent = `${money(remaining)} left in the demo budget`;
  panel.querySelector(".project-copy").textContent = `${agent.completedTasks} complete · ${agent.openTasks} open`;
  panel.querySelector(".next-step").textContent = agent.nextStep;
  const sample = panel.querySelector(".sample-work");
  sample.hidden = !agent.sampleOutput;
  sample.querySelector("p").textContent = agent.sampleOutput ?? "";
  panel.querySelector(".detail-active").textContent = `Last active ${agent.lastActive}`;

  const landmarkList = panel.querySelector(".detail-landmarks");
  landmarkList.hidden = agent.landmarks.length === 0;
  landmarkList.querySelector("ul").replaceChildren(...agent.landmarks.map(({ label }) => {
    const item = document.createElement("li");
    item.textContent = label;
    return item;
  }));

  const pauseButton = panel.querySelector(".pause-button");
  pauseButton.textContent = agent.state === "working" ? "Pause workspace" : agent.state === "paused" ? "Resume workspace" : "Retired";
  pauseButton.disabled = agent.state === "retired";
  pauseButton.addEventListener("click", () => {
    const state = agent.state === "working" ? "paused" : "working";
    try {
      saveAgentStatus(agent.id, state);
      agent.state = state;
      renderDetail();
      chat.sync();
      panel.querySelector(".pause-button").focus({ preventScroll: true });
      showToast(`${agent.name} ${state === "paused" ? "paused" : "resumed"} in this demo.`);
    } catch {
      showToast("Could not update the demo status.");
    }
  });
}

function renderActivity() {
  const entries = [...agent.ledger].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  const body = $("#activity-rows");
  if (!entries.length) {
    body.innerHTML = `<tr><td colspan="4">No demo ledger entries.</td></tr>`;
    return;
  }
  body.replaceChildren(...entries.map((entry) => {
    const row = document.createElement("tr");
    const revenue = entry.kind === "revenue";
    const type = revenue ? "Revenue" : "Cost";
    const status = entry.status === "settled" ? "Settled" : "Tracked";
    row.innerHTML = `
      <td><span class="event-name"></span><span class="event-meta">${type} · ${status}</span></td>
      <td class="ledger-extra"><span class="activity-kind ${entry.kind}"><i></i>${type}</span></td>
      <td class="ledger-extra">${status}</td><td class="amount-cell"></td>`;
    row.querySelector(".event-name").textContent = `${dateLabel.format(new Date(entry.date + "T00:00:00Z"))} · ${entry.description}`;
    const amount = row.querySelector(".amount-cell");
    amount.textContent = `${revenue ? "+" : "−"}${money(entry.amountCents)}`;
    amount.classList.toggle("amount-positive", revenue);
    amount.classList.toggle("negative", !revenue);
    return row;
  }));
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 3200);
}

async function loadAgent() {
  const status = $("#agent-loading");
  try {
    const { agents, islandSlots } = await loadDemoPortfolio();
    const requestedAgent = new URLSearchParams(location.search).get("agent");
    agent = agents.find(({ id }) => id === requestedAgent);
    if (!agent) {
      status.textContent = "Agent not found. Choose an agent from Home.";
      return;
    }
    $("#page-title").textContent = agent.name;
    document.title = `${agent.name} · Archipelago`;
    renderIsland(islandSlots);
    renderDetail();
    renderActivity();
    chat.sync();
    $("#agent-content").hidden = false;
    status.hidden = true;
  } catch {
    status.textContent = "Could not load this agent. Refresh to try again.";
  }
}

void loadAgent();
