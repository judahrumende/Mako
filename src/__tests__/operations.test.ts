import { expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { authority } from "../commerce/authority.js";
import { operations, practiceHearing } from "../commerce/operations.js";
import { ownerClock } from "../commerce/owner-clock.js";

const team = { businessId:"audit", managerId:"mira" };
const stock = { businessId:"stock", managerId:"sol" };
function setup() {
  const db = new Database(":memory:");
  const roles = authority(db);
  for (const entry of [team,stock]) roles.apply({ action:"onboard", ...entry });
  return { db, roles, ops: operations(db) };
}

it("coalesces unchanged checkpoints and preserves original missed deadlines while paused", () => {
  const { db, ops } = setup();
  const day = 86_400_000;
  const first = ops.tick(0);
  expect(first.reviews.map(r => r.nextAt)).toEqual([900000,3600000,21600000,day,2*day,3*day,7*day]);
  expect(ops.tick(day).reviews.every(r => r.runs === 1)).toBe(true);
  const pause = { action:"pause", id:"p" };
  ops.apply(pause);
  const resumed = operations(db);
  expect(() => resumed.apply(practiceHearing("x"))).toThrow(/paused/);
  const { milestones } = ownerClock(0, 35*day, []);
  const paused = resumed.tick(35*day, milestones);
  expect(paused.recoveries.map(r => r.gapCents)).toEqual([100000,1000000]);
  expect(paused.reviews[0].checkedAt).toBe(day);
  resumed.apply({ action:"resume", id:"r" });
  expect(ops.apply(pause).paused).toBe(false);
  const next = ops.tick(35*day, milestones);
  expect(next.reviews.every(r => r.runs === 2)).toBe(true);
  expect(resumed.tick(35*day, milestones)).toEqual(next);
  db.close();
});

it("checks conflicts, challenge, evidence and headroom without reserving a cent", () => {
  const { db, roles, ops } = setup();
  const hearing = practiceHearing("a");
  expect(() => ops.apply({...hearing, judgeId:"sol"})).toThrow(/conflict/);
  hearing.proposals[0].response = "";
  expect(() => ops.apply(hearing)).toThrow(/response/);
  const first = ops.apply(practiceHearing("a"));
  expect(first.cases[0].winner).toBe("audit");
  expect(operations(db).apply(practiceHearing("a"))).toEqual(first);
  expect(() => ops.apply(hearing)).toThrow(/Conflicting/);
  expect(roles.snapshot().reservations).toEqual([]);
  const changed = practiceHearing("b");
  changed.proposals[0].enquiries++;
  expect(ops.apply(changed).cases.at(-1)?.winner).toBe("stock");
  roles.apply({action:"reserve", ...team, effectId:"paid", amountCents:1000});
  expect(ops.apply(practiceHearing("c")).cases.at(-1)?.winner).toBeNull();
  db.close();
});

it("compares equal exposure, subtracts refunds and declines tied requests", () => {
  const { db, ops } = setup();
  const test = { action:"experiment", requestCents:100, exposure:20, hours:24, costCents:0, refundCents:200,
    receiptCents:1000, enquiries:4, paymentDays:1, constraint:"reach", gap:3,
    alternative:"sample", success:"net AUD after refunds", evidence:"test register" };
  const hearing = practiceHearing("tie");
  for (const t of [team,stock]) {
    ops.apply({...test,...t,id:t.businessId});
    const p = hearing.proposals.find(p => p.businessId === t.businessId)!;
    Object.assign(p,{ evidence:t.businessId,exposure:20,enquiries:4,paymentDays:1,
      requestCents:100,projectedNetCents:800,repeatable:false });
  }
  const result = ops.apply(hearing).cases[0];
  expect(result.proposals.every(p => p.score > 0)).toBe(true);
  expect(result.winner).toBeNull();
  const repeat = {...test,...team,id:"second",baselineId:"audit",refundCents:0};
  expect(() => ops.apply({...repeat,hours:30})).toThrow(/Incomparable/);
  expect(ops.apply(repeat).experiments.at(-1)?.deltaCents).toBe(200);
  db.close();
});

it.each(["research","manager"])("requires independent review and atomically transfers %s responsibilities", role => {
  const { db, ops, roles } = setup();
  const agentId = role === "research" ? "lee" : "mira";
  if (role === "research") roles.apply({action:"assign",...team,agentId});
  roles.apply({action:"reserve",...team,effectId:"invoice",amountCents:600});
  roles.apply({action:"settle",effectId:"invoice",status:"unknown",evidence:"interrupted"});
  const performance = { action:"performance",id:"p",role,agentId,...team,target:4,quality:100,
    efficiency:100,reliability:100,learning:100,evidence:"private",validatedFindings:2,verifiedOutcomes:1 };
  expect(ops.apply(performance).performance[0].score).toBe(role === "research" ? 82.5 : 73.75);
  ops.apply({action:"retention",id:"case",performanceId:"p",managerId:"mira",diagnosis:"execution",
    defence:"insufficient time",correction:"check counts",reassignment:"tried review",recurrenceTest:"compare totals"});
  const retire = { action:"retire",id:"final",caseId:"case",chiefId:"chief",successorId:role === "research" ? "mira":"next",
    rationale:"repeated mismatch",handover:"invoice and instructions acknowledged" };
  expect(() => ops.apply(retire)).toThrow(/Independent/);
  ops.apply({action:"review-dispute",id:"review",caseId:"case",judgeId:"judge",upheld:true,evidence:"private missing row"});
  expect(() => ops.apply({...retire,chiefId:"sol"})).toThrow(/mismatch/);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON operations_state BEGIN SELECT RAISE(ABORT,'interruption'); END");
  expect(() => ops.apply(retire)).toThrow(/interruption/);
  expect(roles.snapshot().retired).toEqual([]);
  db.exec("DROP TRIGGER fail");
  const outcome = operations(db).apply(retire);
  expect(ops.apply(retire)).toEqual(outcome);
  expect(roles.snapshot().retired).toEqual([agentId]);
  expect(roles.snapshot().mandate.reservedCents).toBe(600);
  expect(outcome.retention[0].instructions?.recurrenceTest).toBe("compare totals");
  expect(JSON.stringify(outcome.lessons)).not.toContain("private");
  db.close();
});

it("limits the shortlist, tests and focus and keeps profitable experiments after 72 hours", () => {
  const {db,roles,ops} = setup();
  for (let i=0; i<25; i++) {
    const identity = {businessId:"b"+i, managerId:"m"+i};
    roles.apply({action:"onboard",...identity});
    ops.apply({action:"experiment",id:"obs"+i,...identity,exposure:5,hours:24,enquiries:3,paymentDays:1,
      costCents:0,refundCents:0,receiptCents:100,requestCents:20,constraint:"reach",gap:1,alternative:"sample",
      success:"net cents",evidence:"fictional buyer register"});
  }
  expect(ops.tick(0).selection?.counts).toEqual([25,20,10,5]);
  expect(ops.tick(48*3600000).selection?.keep).toEqual([]);
  expect(ops.tick(72*3600000).selection?.keep).toHaveLength(25);
  db.close();
});

it("keeps the Agent when the Judge rejects the allegation", () => {
  const {db,roles,ops} = setup();
  roles.apply({action:"assign",...team,agentId:"worker"});
  ops.apply({action:"performance",...team,agentId:"worker",role:"fulfilment",acceptedDeliveries:1,target:2,
    quality:90,efficiency:90,reliability:90,learning:90,id:"p",evidence:"delivery register"});
  ops.apply({action:"retention",managerId:"mira",id:"case",performanceId:"p",diagnosis:"execution",
    correction:"quality checks",defence:"delayed payment",reassignment:"review",recurrenceTest:"compare receipts"});
  ops.apply({action:"review-dispute",caseId:"case",id:"j",judgeId:"judge",upheld:false,evidence:"no overdue delivery"});
  const decision = {id:"d",caseId:"case",chiefId:"chief",rationale:"no overdue delivery"};
  expect(() => ops.apply({...decision,action:"retire"})).toThrow(/upheld/);
  expect(ops.apply({...decision,action:"retain"}).retention[0].decision?.successorId).toBeNull();
  expect(roles.snapshot().retired).toEqual([]);
  db.close();
});

it("serializes competing writers and survives a complete database reopen", () => {
  const directory = mkdtempSync(join(tmpdir(),"portfolio-operations-"));
  const file = join(directory,"practice.db");
  const first = new Database(file), second = new Database(file,{timeout:0});
  try {
    const a = operations(first), b = operations(second);
    const pause = {id:"p", action:"pause"};
    first.transaction(() => {
      a.apply(pause);
      expect(() => b.apply(pause)).toThrow(/locked/);
    }).immediate();
    expect(b.apply(pause).paused).toBe(true);
    first.close();
    second.close();
    const reopened = new Database(file);
    try {
      expect(operations(reopened).snapshot().paused).toBe(true);
      expect(reopened.prepare("SELECT count(*) FROM operations_commands").pluck().get()).toBe(1);
    } finally { reopened.close(); }
  } finally {
    if (first.open) first.close();
    if (second.open) second.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
