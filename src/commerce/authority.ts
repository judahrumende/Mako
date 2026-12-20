import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

type Command = Record<string, unknown>;
type Team = { businessId: string; managerId: string; agentIds: string[]; ledgerId: string };
type Reservation = {
  businessId: string; managerId: string; effectId: string; amountCents: number;
  status: "reserved" | "unknown" | "spent" | "released";
};
type State = {
  version: 0 | 1; chiefId: string; teams: Team[]; retired: string[];
  floor: number; protectedCents: number; limit: number; reservations: Reservation[];
  reversible?: string;
  rolledBack?: string;
};

function initial(): State {
  return { version: 0, chiefId: "chief", teams: [], retired: [], floor: 1000,
    protectedCents: 1000, limit: 1000, reservations: [] };
}

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}
function id(value: unknown) {
  check(typeof value === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,127}$/.test(value), "Invalid identity");
  return value;
}
function evidence(value: unknown) {
  check(typeof value === "string" && value.trim() && value.length <= 2000, "Evidence required");
  return value.trim();
}
function cents(value: unknown) {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0, "Invalid cents");
  return value;
}
function record(value: unknown, keys: string[]): Command {
  check(value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every(k => keys.includes(k)), "Unsupported legacy fields");
  return value as Command;
}
function availableIdentity(state: State, actor: string) {
  check(actor !== state.chiefId && !state.retired.includes(actor)
    && !state.teams.some(t => t.managerId === actor || t.agentIds.includes(actor)), "Identity already assigned or retired");
}
function add(state: State, team: Team) {
  check(state.teams.length < 100, "Manager limit reached");
  check(!state.teams.some(t => t.businessId === team.businessId || t.ledgerId === team.ledgerId), "Duplicate Business or ledger");
  availableIdentity(state, team.managerId);
  state.teams.push(team);
  state.version = 1;
}
function mandate(state: State) {
  let reservedCents = 0, spentCents = 0;
  for (const r of state.reservations) {
    if (r.status === "spent") spentCents += r.amountCents;
    else if (r.status !== "released") reservedCents += r.amountCents;
  }
  check(Number.isSafeInteger(spentCents + reservedCents), "Unsafe commitments total");
  const availableCents = Math.min(state.limit, 2000 - state.protectedCents) - spentCents - reservedCents;
  return { fundsCents: 2000, protectedCents: state.protectedCents, reservedCents, spentCents,
    availableCents: state.rolledBack ? 0 : Math.max(0, availableCents), limitCents: state.limit, minimumProtectedCents: state.floor };
}

// Only accept a relationship manifest. Credentials, account access and ledger contents
// stay with their original custodians. The caller retains the untouched legacy source.
function preview(input: unknown) {
  const legacy = record(input, ["chiefId", "teams", "reserveAudCents", "monthlyAudCents"]);
  const state = initial();
  state.chiefId = id(legacy.chiefId);
  state.floor = state.protectedCents = Math.max(1000, cents(legacy.reserveAudCents));
  state.limit = Math.min(1000, cents(legacy.monthlyAudCents));
  check(Array.isArray(legacy.teams) && legacy.teams.length, "Missing legacy Teams");
  const origins = legacy.teams.map(value => {
    const t = record(value, ["businessId", "chiefId", "managerId", "workerIds", "ledgerId", "evidence", "pending"]);
    const chiefId = id(t.chiefId);
    const team: Team = { businessId: id(t.businessId), managerId: id(t.managerId), ledgerId: id(t.ledgerId), agentIds: [] };
    check(chiefId === state.chiefId || chiefId === team.managerId, "Ambiguous Chief transfer");
    add(state, team);
    check(Array.isArray(t.workerIds) && Array.isArray(t.pending), "Incomplete Worker or effect mapping");
    for (const w of t.workerIds) {
      const worker = id(w);
      availableIdentity(state, worker);
      team.agentIds.push(worker);
    }
    const pending = t.pending.map(value => {
      const effect = record(value, ["effectId", "amountCents"]);
      const effectId = id(effect.effectId), amountCents = cents(effect.amountCents);
      check(!state.reservations.some(r => r.effectId === effectId), "Duplicate pending effect");
      state.reservations.push({ businessId: team.businessId, managerId: chiefId, effectId, amountCents, status: "unknown" });
      return { effectId, amountCents };
    });
    return { businessId: team.businessId, ledgerId: team.ledgerId, chiefId, workerIds: team.agentIds,
      managerId: team.managerId, evidence: evidence(t.evidence), pending };
  });
  const source = { chiefId: state.chiefId, reserveAudCents: legacy.reserveAudCents, monthlyAudCents: legacy.monthlyAudCents, teams: origins };
  const digest = createHash("sha256").update(JSON.stringify({ version: 1, source })).digest("hex");
  state.reversible = digest;
  return { state, source, digest };
}

type Role = "chief" | "manager" | "agent";
function requireTeam(state: State, actorId: string, businessId: string, role: Role) {
  const team = state.teams.find(t => t.businessId === businessId);
  check(team && ((role === "chief" && state.chiefId === actorId)
    || (role === "manager" && team.managerId === actorId)
    || (role === "agent" && team.agentIds.includes(actorId))), "Role or Business mismatch");
  return team;
}

// Owner commands for a disposable rehearsal only. No provider or payment authority.
// A single row serializes the whole shared mandate, including all Team changes.
export function authority(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS portfolio_authority (singleton INTEGER PRIMARY KEY CHECK(singleton=1), body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS portfolio_authority_history (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, event TEXT NOT NULL);
  `);
  function read(): State {
    const row = db.prepare("SELECT body FROM portfolio_authority WHERE singleton=1").get() as { body: string } | undefined;
    if (!row) return initial();
    const state: State = JSON.parse(row.body);
    check(state.version === 1 || state.version === 0, "Unsupported authority version");
    return state;
  }
  function view(state: State) {
    const rows = db.prepare("SELECT seq, at, event FROM portfolio_authority_history ORDER BY seq").all() as
      { seq: number; at: number; event: string }[];
    const teams = state.teams.map(t => ({ ...t, spentCents: state.reservations.reduce((total, r) =>
      total + (r.businessId === t.businessId && r.status === "spent" ? r.amountCents : 0), 0) }));
    return { version: state.version, chiefId: state.chiefId, teams, retired: state.retired,
      mandate: mandate(state), reservations: state.reservations, digest: state.reversible, rolledBack: state.rolledBack,
      history: rows.map(({ seq, at, event }) => ({ seq, at, ...JSON.parse(event) as Command })) };
  }
  const apply = db.transaction((command: Command) => {
    let state = read();
    const { action } = command;
    let event: Command;
    if (action === "preview" || action === "migrate") {
      check(!state.version, "Authority already configured");
      const plan = preview(command.legacy);
      check(!state.rolledBack || state.rolledBack === plan.digest, "Restore original legacy mapping first");
      if (action === "preview") return view(plan.state);
      check(plan.digest === command.digest, "Migration preview mismatch");
      state = plan.state;
      event = { action, digest: plan.digest, source: plan.source };
    } else if (action === "rollback") {
      check(state.reversible && state.reversible === command.digest, "Rollback unsafe after subsequent changes");
      event = { action, digest: state.reversible };
      state = { ...initial(), rolledBack: state.reversible };
    } else {
      check(!state.rolledBack, "Restore legacy authority before new work");
      delete state.reversible;
      if (action === "protect") {
        const protectedCents = cents(command.protectedCents);
        const { spentCents, reservedCents } = mandate(state);
        check(state.version && protectedCents >= state.floor && protectedCents + spentCents + reservedCents <= 2000,
          "Reserve conflicts with protections or commitments");
        state.protectedCents = protectedCents;
        event = { action, protectedCents, evidence: evidence(command.evidence) };
      } else if (action === "settle") {
        const effectId = id(command.effectId), status = command.status;
        check(status === "spent" || status === "released" || status === "unknown", "Invalid settlement");
        const r = state.reservations.find(r => r.effectId === effectId);
        check(r && (command.businessId === undefined || r.businessId === command.businessId), "Unknown effect");
        if (r.status === status) return view(read());
        check(r.status === "reserved" || r.status === "unknown", "Effect already settled");
        r.status = status;
        event = { action, effectId, status, businessId: r.businessId, evidence: evidence(command.evidence) };
      } else {
        const businessId = id(command.businessId), managerId = id(command.managerId);
        event = { action, businessId, managerId };
        if (action === "onboard") {
          if (state.teams.some(t => t.businessId === businessId && t.managerId === managerId)) return view(read());
          add(state, { businessId, managerId, ledgerId: businessId, agentIds: [] });
        } else {
          const team = requireTeam(state, managerId, businessId, "manager");
          if (action === "assign") {
            const agentId = id(command.agentId);
            if (team.agentIds.includes(agentId)) return view(read());
            availableIdentity(state, agentId);
            team.agentIds.push(agentId);
            event.agentId = agentId;
          } else if (action === "handover" || action === "retire-agent") {
            const successorId = id(command.successorId);
            if (action === "handover") {
              availableIdentity(state, successorId);
              team.managerId = successorId;
              state.retired.push(managerId);
            } else {
              const agentId = id(command.agentId);
              requireTeam(state, agentId, businessId, "agent");
              check(successorId !== agentId && (successorId === managerId || team.agentIds.includes(successorId)),
                "Successor must belong to the same Team");
              team.agentIds.splice(team.agentIds.indexOf(agentId), 1);
              state.retired.push(agentId);
              event.agentId = agentId;
            }
            event.successorId = successorId;
            event.evidence = evidence(command.evidence);
            event.commitments = state.reservations.filter(r => r.businessId === businessId
              && (r.status === "unknown" || r.status === "reserved")).map(r => r.effectId);
          } else if (action === "reserve") {
            const effectId = id(command.effectId), amountCents = cents(command.amountCents);
            const prior = state.reservations.find(r => r.effectId === effectId);
            if (prior) {
              check(prior.businessId === businessId && prior.managerId === managerId && prior.amountCents === amountCents,
                "Conflicting effect identity");
              return view(read());
            }
            check(amountCents > 0 && amountCents <= mandate(state).availableCents, "Shared allowance exceeded");
            state.reservations.push({ businessId, managerId, effectId, amountCents, status: "reserved" });
            event = { ...event, effectId, amountCents };
          } else throw new Error("Unknown authority action");
        }
      }
    }
    db.prepare("INSERT OR REPLACE INTO portfolio_authority VALUES(1,?)").run(JSON.stringify(state));
    db.prepare("INSERT INTO portfolio_authority_history(at,event) VALUES(?,?)").run(Date.now(), JSON.stringify(event));
    return view(state);
  });
  const snapshot = db.transaction(() => view(read()));
  return {
    snapshot: () => snapshot(),
    apply: (command: Command) => apply.immediate(command),
    requireRole(actorId: string, businessId: string, role: Role) {
      requireTeam(read(), actorId, businessId, role);
    },
  };
}
