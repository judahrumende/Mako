// Disposable portfolio only. Timers and Judge findings cannot authorise spending.
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { authority } from "./authority.js";
import { practicePortfolio, practiceOpportunities, judgePractice, screenPractice } from "./practice-portfolio.js";

type Command = Record<string, unknown>;
const hour = 3_600_000;
const cadence = {
  resources: hour / 4, finances: hour, opportunities: 6 * hour,
  performance: 24 * hour, strategy: 48 * hour, allocation: 72 * hour, report: 168 * hour,
};
const rubric = { net: 30, demand: 25, speed: 20, affordability: 15, scalability: 10 };
const weights = { contribution: 35, quality: 25, efficiency: 15, reliability: 15, learning: 10 };
const metrics = { research: "validatedFindings", fulfilment: "acceptedDeliveries", manager: "verifiedOutcomes" };

function field(c: Command, key: string) {
  const v = c[key];
  if (typeof v !== "string" || !v.trim() || v.length > 1000) throw Error("Missing or invalid " + key);
  return v.trim();
}

function count(c: Command, key: string, max = Number.MAX_SAFE_INTEGER) {
  const v = c[key];
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > max) throw Error("Invalid " + key);
  return v;
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v)).digest("hex");
}

// Only these observations can support a practice recommendation. Arguments and
// challenges are private and can never override the recorded demand or cost.
export function practiceHearing(id: string) {
  const offers = practiceOpportunities();
  return {
    action: "judge", id, judgeId: "judge",
    proposals: practicePortfolio().cases.map(({ argument, challenge, response }, index) => {
      const { enquiries, projectedNetCents, paymentDays, requestCents, repeatable } = offers[index];
      return {
        businessId: index ? "stock" : "audit", managerId: index ? "sol" : "mira",
        argument, challenge, response, evidence: offers[index].name, exposure: 10,
        enquiries, projectedNetCents, paymentDays, requestCents, repeatable,
        stop: "Stop if no paid order follows the sample test.", measurement: "Distinct paid orders",
      };
    }),
  };
}

type Authority = ReturnType<typeof authority>;
function independent(c: Command, roles: Authority) {
  const judgeId = field(c, "judgeId");
  const { teams, chiefId, retired } = roles.snapshot();
  if (judgeId === chiefId || retired.includes(judgeId) || teams.some(t => t.managerId === judgeId || t.agentIds.includes(judgeId))) {
    throw Error("Judge conflict");
  }
  return judgeId;
}

function hearing(c: Command, roles: Authority, experiments: Recorded<ReturnType<typeof experiment>>[]) {
  const judgeId = independent(c, roles);
  const availableCents = roles.snapshot().mandate.availableCents;
  if (!Array.isArray(c.proposals) || c.proposals.length < 2) throw Error("Competing proposals required");
  const seen = new Set<string>();
  const fixtures = practiceHearing("reference").proposals;
  const proposals = c.proposals.map((p: Command) => {
    const businessId = field(p, "businessId"), managerId = field(p, "managerId");
    roles.requireRole(managerId, businessId, "manager");
    if (seen.has(businessId)) throw Error("Duplicate proposal");
    seen.add(businessId);
    const argument = field(p, "argument"), challenge = field(p, "challenge"), response = field(p, "response");
    const stop = field(p, "stop"), measurement = field(p, "measurement");
    const fixture = fixtures.find(f => f.businessId === businessId);
    const evidence = field(p, "evidence");
    const facts = { exposure: count(p, "exposure"), enquiries: count(p, "enquiries"),
      projectedNetCents: count(p, "projectedNetCents"), paymentDays: count(p, "paymentDays"),
      requestCents: count(p, "requestCents"), repeatable: p.repeatable, evidence };
    const experimentRecord = experiments.find(e => e.id === evidence && e.businessId === businessId && e.managerId === managerId);
    if (typeof facts.repeatable !== "boolean") throw Error("Missing repeatability evidence");
    const verified = experimentRecord ? experimentRecord.exposure === facts.exposure &&
      experimentRecord.enquiries === facts.enquiries && experimentRecord.netCents === facts.projectedNetCents &&
      experimentRecord.paymentDays === facts.paymentDays && experimentRecord.requestCents === facts.requestCents && !facts.repeatable && experimentRecord.costs === 0 :
      !!fixture && Object.entries(facts).every(([k,v]) => fixture[k as keyof typeof fixture] === v);
    const offer = experimentRecord ? { ...facts, repeatable: false, name: evidence, market: businessId,
      sampleCostCents: experimentRecord.costs, evidence: "verified" as const, reachable: true, permitted: true, deliverable: true }
      : practiceOpportunities().find(o => o.name === evidence);
    const hours = experimentRecord?.hours ?? 24;
    const score = verified && offer && facts.requestCents <= availableCents
      ? judgePractice([offer], [{ name: evidence, argument, challenge, response }]).cases[0]?.score ?? 0 : 0;
    return { businessId, managerId, argument, challenge, response, stop, measurement, ...facts, hours, verified, score };
  }).sort((a,b) => b.score - a.score);
  const comparable = proposals.every(p => p.exposure === proposals[0].exposure && p.hours === proposals[0].hours);
  const winner = comparable && proposals[0].score > proposals[1].score ? proposals[0].businessId : null;
  const rationale = winner ? winner + " leads on verified, affordable practice evidence. Payment approval is separate."
    : "No unique affordable leader with verified evidence. Decline all requests.";
  return { judgeId, proposals, winner, rationale, rubric, availableCents };
}

function performance(c: Command, roles: Authority) {
  const businessId = field(c, "businessId"), agentId = field(c, "agentId");
  const role = field(c, "role");
  if (role !== "research" && role !== "fulfilment" && role !== "manager") throw Error("Invalid role");
  roles.requireRole(agentId, businessId, role === "manager" ? "manager" : "agent");
  const target = count(c, "target"), achieved = count(c, metrics[role]);
  if (!target) throw Error("Missing performance target");
  const marks = { contribution: Math.min(100, achieved / target * 100),
    quality: count(c, "quality", 100), efficiency: count(c, "efficiency", 100),
    reliability: count(c, "reliability", 100), learning: count(c, "learning", 100) };
  const score = Object.entries(weights).reduce((sum,[k,w]) => sum + marks[k as keyof typeof marks] * w, 0) / 100;
  return { businessId, agentId, role, metric: metrics[role], target, achieved, marks, weights, score,
    evidence: field(c, "evidence") };
}

function experiment(c: Command, roles: Authority) {
  const businessId = field(c, "businessId"), managerId = field(c, "managerId");
  roles.requireRole(managerId, businessId, "manager");
  const exposure = count(c, "exposure"), hours = count(c, "hours");
  if (!hours || !exposure) throw Error("Insufficient test exposure");
  const costs = count(c, "costCents"), refunds = count(c, "refundCents"), receipts = count(c, "receiptCents");
  const netCents = receipts - costs - refunds;
  if (!Number.isSafeInteger(netCents)) throw Error("Unsafe net amount");
  const enquiries = count(c, "enquiries", exposure), paymentDays = count(c, "paymentDays");
  return { businessId, managerId, exposure, hours, enquiries, paymentDays, requestCents: c.requestCents === undefined ? 0 : count(c,"requestCents"), costs, refunds, receipts, netCents,
    constraint: field(c, "constraint"), gap: count(c, "gap"), alternative: field(c, "alternative"),
    success: field(c, "success"), evidence: field(c, "evidence") };
}

type Recorded<T> = T & { id: string, at: number };
type Retention = Recorded<{
  businessId: string, managerId: string, agentId: string, performanceId: string, role: string,
  diagnosis: string, defence: string, correction: string, reassignment: string, recurrenceTest: string,
  finding?: { judgeId: string, evidence: string, upheld: boolean },
  instructions?: { mistake: string, correction: string, recurrenceTest: string },
  decision?: { chiefId: string, successorId: string | null, rationale: string },
}>;
export type State = {
  startedAt?: number,
  paused: boolean,
  selection?: ReturnType<typeof selection>,
  reviews: { name: keyof typeof cadence, checkedAt: number, nextAt: number, runs: number, fingerprint: string }[],
  recoveries: { metric?:string, deadline: number, gapCents: number, plan: string, weakBusinesses: string[], availableCents: number }[],
  cases: Recorded<ReturnType<typeof hearing>>[],
  performance: Recorded<ReturnType<typeof performance>>[],
  experiments: Recorded<ReturnType<typeof experiment> & { baselineId?: string, deltaCents?: number }>[],
  retention: Retention[],
  lessons: { source: string, circumstance: string, correction: string, test: string, reviewAt: number }[],
};

function transition(state: State, c: Command, roles: Authority, at: number, id: string) {
  if (c.action === "pause" || c.action === "resume") {
    state.paused = c.action === "pause";
    return;
  }
  if (state.paused) throw Error("Operations paused");
  switch (c.action) {
    case "judge":
      state.cases.push({ id, at, ...hearing(c, roles, state.experiments) });
      return;
    case "performance":
      state.performance.push({ id, at, ...performance(c, roles) });
      return;
    case "experiment": {
      const result = experiment(c, roles);
      const baseline = state.experiments.find(e => e.id === c.baselineId);
      if (c.baselineId !== undefined && (!baseline || baseline.exposure !== result.exposure ||
        baseline.hours !== result.hours || baseline.success !== result.success || baseline.businessId !== result.businessId)) {
        throw Error("Incomparable baseline");
      }
      const comparison = baseline ? { baselineId: baseline.id, deltaCents: result.netCents - baseline.netCents } : {};
      if (baseline && !Number.isSafeInteger(comparison.deltaCents)) throw Error("Unsafe comparison");
      state.experiments.push({ id, at, ...result, ...comparison });
      return;
    }
    case "retention": {
      const p = state.performance.find(e => e.id === c.performanceId);
      if (!p || state.retention.some(r => r.agentId === p.agentId && !r.decision)) throw Error("Missing or contested evidence");
      const { agentId, businessId, role } = p;
      const managerId = field(c, "managerId");
      roles.requireRole(managerId, businessId, "manager");
      roles.requireRole(agentId, businessId, role === "manager" ? "manager" : "agent");
      state.retention.push({ id, at, agentId, businessId, managerId, role, performanceId: p.id,
        diagnosis: field(c,"diagnosis"), defence: field(c,"defence"), correction: field(c,"correction"),
        reassignment: field(c,"reassignment"), recurrenceTest: field(c,"recurrenceTest") });
      return;
    }
    case "review-dispute":
    case "retain":
    case "retire": {
      const r = state.retention.find(r => r.id === c.caseId);
      if (!r || r.decision) throw Error("No open retention case");
      const { businessId, managerId, agentId } = r;
      roles.requireRole(managerId, businessId, "manager");
      if (c.action === "review-dispute") {
        if (r.finding || typeof c.upheld !== "boolean") throw Error("Invalid disputed finding");
        r.finding = { judgeId: independent(c, roles), evidence: field(c,"evidence"), upheld: c.upheld };
        return;
      }
      const chiefId = field(c,"chiefId"), rationale = field(c,"rationale");
      roles.requireRole(chiefId, businessId, "chief");
      if (!r.finding) throw Error("Independent review required");
      if (c.action === "retain") {
        r.decision = { chiefId, rationale, successorId: null };
        return;
      }
      if (r.diagnosis !== "execution" || !r.finding.upheld) throw Error("No upheld execution failure");
      const successorId = field(c,"successorId");
      roles.apply({ action: r.role === "manager" ? "handover" : "retire-agent", businessId, managerId,
        agentId, successorId, evidence: field(c,"handover") });
      r.decision = { chiefId, rationale, successorId };
      r.instructions = { mistake: r.finding.evidence, correction: r.correction, recurrenceTest: r.recurrenceTest };
      // Never share free text or caller-supplied IDs across Teams.
      state.lessons.push({ source: digest(r.id), circumstance: r.role + " execution failure",
        correction: "Require a second check of " + metrics[r.role as keyof typeof metrics] + " before sign-off.",
        test: "Repeat the original test under equal exposure and compare verified outcomes.", reviewAt: at + 168 * hour });
      return;
    }
    default: throw Error("Unknown operations action");
  }
}

// A practice screening run never creates Teams or grants authority. Only the
// latest observation of each Business influences the current allocation.
function selection(s: State, available: number, elapsed: number) {
  const latest = [...new Map(s.experiments.map(e => [e.businessId, e])).values()];
  const candidates = latest.map(e => ({
    name: e.businessId, market: e.businessId, permitted: e.requestCents <= available, deliverable: true,
    reachable: e.exposure > 0, sampleCostCents: e.costs, evidence: "verified" as const,
    enquiries: e.enquiries, projectedNetCents: e.netCents, paymentDays: e.paymentDays,
    repeatable: false, requestCents: e.requestCents,
  }));
  const {counts, focus} = screenPractice(candidates);
  const profitable = latest.filter(e => e.netCents > 0).map(e => e.businessId);
  const inconclusive = latest.filter(e => e.netCents <= 0 && e.enquiries > 0).map(e => e.businessId);
  return { counts, focus: focus.map(e => e.name), inconclusive,
    keep: elapsed >= 72 * hour ? profitable : [], availableCents: available };
}

export function operations(db: Database.Database, time = Date.now) {
  const roles = authority(db);
  db.exec(`CREATE TABLE IF NOT EXISTS operations_state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS operations_commands (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL)`);
  const read = db.prepare("SELECT data FROM operations_state WHERE id=1");
  const save = db.prepare("INSERT OR REPLACE INTO operations_state VALUES (1,?)");
  function snapshot(): State {
    const row = read.get() as {data:string} | undefined;
    return row ? JSON.parse(row.data) : { paused:false, reviews:[], recoveries:[], cases:[],
      performance:[], experiments:[], retention:[], lessons:[] };
  }
  const apply = db.transaction((c: Command) => {
    const id = field(c,"id"), at = time(), fingerprint = digest(c);
    const prior = db.prepare("SELECT fingerprint FROM operations_commands WHERE id=?").get(id) as {fingerprint:string} | undefined;
    const state = snapshot();
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw Error("Conflicting command replay");
      return state;
    }
    transition(state, c, roles, at, id);
    db.prepare("INSERT INTO operations_commands VALUES (?,?,?,?)").run(id,fingerprint,c.action,at);
    save.run(JSON.stringify(state));
    return state;
  });
  const tick = db.transaction((now:number, milestones: readonly {metric?:string,deadline:number, gapAtDeadlineCents:number|null}[] = []) => {
    if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid checkpoint time");
    const s = snapshot();
    const { mandate, version, teams, reservations } = roles.snapshot();
    let changed = false;
    for (const { metric, deadline, gapAtDeadlineCents: gapCents } of milestones) {
      if (!Number.isSafeInteger(deadline) || deadline < 0 || now <= deadline || !gapCents || gapCents < 0 ||
        !Number.isSafeInteger(gapCents) || s.recoveries.some(r => r.deadline === deadline)) continue;
      const weakBusinesses = [...new Map(s.experiments.map(e=>[e.businessId,e])).values()].filter(e=>e.netCents<=0).map(e=>e.businessId);
      s.recoveries.push({ metric, deadline, gapCents, weakBusinesses, availableCents: mandate.availableCents,
        plan: "Preserve open orders and reserves. Review weak offers for reach, rejection and settlement delay. Run a free alternative against the frozen baseline before seeking any reallocation." });
      changed = true;
    }
    if (!s.paused) {
      s.startedAt ??= now;
      const elapsed = now - s.startedAt;
      if (!changed && s.reviews.length && s.reviews.every(r => now < r.nextAt)) return s;
      const fingerprint = digest([version, mandate, teams, reservations, s.experiments.length, s.performance.length, s.cases.length,
        s.retention, s.recoveries, milestones.map(m => [m.deadline, m.gapAtDeadlineCents])]);
      let updateSelection = false;
      for (const name of Object.keys(cadence) as (keyof typeof cadence)[]) {
        const previous = s.reviews.find(r => r.name === name);
        if (previous && now < previous.nextAt) continue;
        const interval = cadence[name];
        const nextAt = previous ? previous.nextAt + (1 + Math.floor((now - previous.nextAt) / interval)) * interval : now + interval;
        const runs = (previous?.runs ?? 0) + Number(previous?.fingerprint !== fingerprint);
        if (["opportunities", "strategy", "allocation"].includes(name) && (previous?.fingerprint !== fingerprint || (name === "allocation" && previous.checkedAt === s.startedAt))) {
          updateSelection = true;
        }
        const review = {name, checkedAt: now, nextAt, runs, fingerprint};
        if (previous) Object.assign(previous, review);
        else s.reviews.push(review);
        changed = true;
      }
      if (updateSelection) s.selection = selection(s, mandate.availableCents, elapsed);
    }
    if (changed) save.run(JSON.stringify(s));
    return s;
  });
  return { snapshot, apply: apply.immediate, tick: tick.immediate };
}
