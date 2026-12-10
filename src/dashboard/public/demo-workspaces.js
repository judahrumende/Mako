const addedKey = "archipelago.demo.added";
const statusKey = "archipelago.demo.status";
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export const money = (cents) => currency.format(cents / 100);
export const agentUrl = (id) => `/agents?${new URLSearchParams({ agent: id })}`;
export const agentStatus = { working: "Working", paused: "Paused", retired: "Retired" };

export async function loadDemoPortfolio() {
  const response = await fetch("/api/demo/portfolio", { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("The demo portfolio is unavailable.");
  const portfolio = await response.json();
  const added = JSON.parse(sessionStorage.getItem(addedKey) ?? "[]");
  const states = JSON.parse(sessionStorage.getItem(statusKey) ?? "{}");
  portfolio.agents = [...portfolio.agents, ...added].map((agent) => ({
    ...agent,
    state: states[agent.id] ?? agent.state,
  }));
  return portfolio;
}

export function addDemoAgent(name, focus) {
  const added = JSON.parse(sessionStorage.getItem(addedKey) ?? "[]");
  const id = `sample-${crypto.randomUUID()}`;
  added.push({
    id, name, focus, state: "working", earnedCents: 0, spentCents: 0, budgetCents: 2000,
    completedTasks: 0, openTasks: 0, lastActive: "just now", project: "No project yet.",
    nextStep: "No tasks yet", ledger: [], landmarks: [],
  });
  sessionStorage.setItem(addedKey, JSON.stringify(added));
  return id;
}

export function saveAgentStatus(id, state) {
  const states = JSON.parse(sessionStorage.getItem(statusKey) ?? "{}");
  sessionStorage.setItem(statusKey, JSON.stringify({ ...states, [id]: state }));
}
