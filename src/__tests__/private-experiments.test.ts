import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { createPrivateExperiment, listPrivateExperiments, readPrivateExperiment, readPrivateExperiments, recordHeldRehearsal, revisePrivateExperiment } from "../commerce/private-experiments.js";
import { commercialMandate } from "../commerce/commercial-mandate.js";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import type { Server } from "node:http";

vi.mock("../dashboard/dashboard-runtime.js", () => ({ startDashboardRuntime: () => {} }));
const homes: string[] = [];
let server: Server | undefined;
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); server = undefined; }
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home,{recursive:true,force:true});
});
const input = {
  workspaceId:"main",businessId:"business-a",requestId:"plan-1",hypothesis:"A bounded synthetic parser can identify malformed invoice rows.",
  exclusions:["No customer files","No network","No payment or contact"],successMeasure:"All expected synthetic rows match.",
  stopCondition:"Hold on any unexpected host access or mismatch.",costCeilingMinor:0,currency:"AUD",expiresAt:1_900_000_000_000,
};
const ref = (kind:string,id:string,revision=1) => ({kind,id,revision,workspaceId:"main",businessId:"business-a"});

it("creates only a private scoped record, preserves immutable revisions, and exposes unavailable evidence without treating it as zero", () => {
  const home = mkdtempSync(join(tmpdir(),"mako-experiment-")); homes.push(home); vi.stubEnv("ARCHIPELAGO_HOME",home);
  expect(listPrivateExperiments("main","business-a")).toEqual([]);
  expect(readPrivateExperiments("main","business-a")).toEqual({availability:"unavailable",experiments:[]});
  expect(readdirSync(home)).toEqual([]);
  const created = createPrivateExperiment(input,1_800_000_000_000);
  expect(created).toMatchObject({revision:1,decision:"private",permissionState:"not-granted",costCeilingMinor:0,
    remainingMs:input.expiresAt-1_800_000_000_000,evidenceLevel:null,evidenceAvailability:"unavailable",actualCostMinor:null,reservedCostMinor:null});
  expect(readdirSync(home)).toEqual(["commercial-operation.db"]);
  expect(commercialMandate()).toBeUndefined();
  expect(commercialLaunchClock().launch).toBeNull();
  expect(createPrivateExperiment(input,1_800_000_000_001)).toMatchObject({experimentId:created.experimentId,revision:1,hypothesis:input.hypothesis});
  expect(() => createPrivateExperiment({...input,hypothesis:"Changed content with the same identity."})).toThrow(/conflict/i);
  const revision = revisePrivateExperiment("main","business-a",created.experimentId,1,
    {...input,requestId:"rev-2",hypothesis:"Refined hypothesis."},1_800_000_000_100);
  expect(revision).toMatchObject({revision:2,expiresAt:input.expiresAt,costCeilingMinor:0,hypothesis:"Refined hypothesis."});
  expect(readPrivateExperiment("main","business-a",created.experimentId,1)).toMatchObject({experimentId:created.experimentId,revision:1,hypothesis:input.hypothesis});
  expect(revisePrivateExperiment("main","business-a",created.experimentId,1,
    {...input,requestId:"rev-2",hypothesis:"Refined hypothesis."},1_800_000_000_500)).toMatchObject({experimentId:created.experimentId,revision:2,hypothesis:"Refined hypothesis."});
  expect(readPrivateExperiment("other","business-a",created.experimentId)).toBeNull();
  expect(() => revisePrivateExperiment("main","business-a",created.experimentId,1,{...input,requestId:"rev-3"})).toThrow(/changed/i);
  expect(() => revisePrivateExperiment("main","business-a",created.experimentId,2,{...input,requestId:"rev-4",expiresAt:input.expiresAt+1})).toThrow(/expiry/i);
});

it("keeps stale and unknown scoped evidence references explicitly unavailable", () => {
  const home = mkdtempSync(join(tmpdir(),"mako-experiment-unknown-evidence-")); homes.push(home); vi.stubEnv("ARCHIPELAGO_HOME",home);
  const stale = ref("observation","missing-observation",999);
  const experiment = createPrivateExperiment({...input,requestId:"unknown-evidence",evidenceRefs:[stale]},1_800_000_000_000);
  expect(experiment.evidenceRefs).toEqual([stale]);
  expect(experiment).toMatchObject({evidenceAvailability:"unavailable",evidenceLevel:null,actualCostMinor:null,reservedCostMinor:null});
  expect(readPrivateExperiment("main","business-a",experiment.experimentId)).toMatchObject({
    evidenceAvailability:"unavailable",evidenceLevel:null,actualCostMinor:null,reservedCostMinor:null,
  });
  expect(() => createPrivateExperiment({...input,requestId:"foreign-evidence",evidenceRefs:[{...stale,businessId:"business-b"}]})).toThrow(/scope/i);
});

it("pins a synthetic rehearsal to exact scoped refs and durably holds it without invoking a runtime", () => {
  const home = mkdtempSync(join(tmpdir(),"mako-held-rehearsal-")); homes.push(home); vi.stubEnv("ARCHIPELAGO_HOME",home);
  const experiment = createPrivateExperiment(input,1_800_000_000_000);
  const held = recordHeldRehearsal({workspaceId:"main",businessId:"business-a",experimentId:experiment.experimentId,revision:1,
    requestId:"rehearse-1",candidateRef:ref("candidate","sha256-candidate"),dependenciesRef:ref("dependencies","deps-v1"),contractRef:ref("contract","sha256-contract"),
    fixtureRef:ref("fixture","fixture-set-v1"),expectedAnswersRef:ref("expected-answers","expected-v1"),runtimeRef:null,
    heldReason:"Restricted runtime is unavailable for this host."},1_800_000_000_200);
  expect(held).toMatchObject({status:"held",reason:"Restricted runtime is unavailable for this host.",evidenceLevel:null,availability:"unavailable",costMinor:null,elapsedMs:null,
    candidateRef:ref("candidate","sha256-candidate"),dependenciesRef:ref("dependencies","deps-v1"),fixtureRef:ref("fixture","fixture-set-v1"),expectedAnswersRef:ref("expected-answers","expected-v1")});
  expect(readPrivateExperiment("main","business-a",experiment.experimentId)?.rehearsal).toEqual(held);
  expect(recordHeldRehearsal({workspaceId:"main",businessId:"business-a",experimentId:experiment.experimentId,revision:1,
    requestId:"  rehearse-1  ",candidateRef:ref("candidate","sha256-candidate"),dependenciesRef:ref("dependencies","deps-v1"),contractRef:ref("contract","sha256-contract"),
    fixtureRef:ref("fixture","fixture-set-v1"),expectedAnswersRef:ref("expected-answers","expected-v1"),runtimeRef:null,
    heldReason:"Restricted runtime is unavailable for this host."},1_800_000_000_500)).toEqual(held);
  expect(() => recordHeldRehearsal({workspaceId:"main",businessId:"business-a",experimentId:experiment.experimentId,revision:1,
    requestId:"rehearse-2",candidateRef:ref("candidate","sha256-candidate"),dependenciesRef:ref("dependencies","deps-v1"),contractRef:ref("contract","sha256-contract"),
    fixtureRef:ref("fixture","fixture-set-v1"),expectedAnswersRef:ref("expected-answers","expected-v1","2" as unknown as number),
    heldReason:"Unavailable."})).toThrow(/scope|reference/i);
  expect(() => recordHeldRehearsal({workspaceId:"main",businessId:"business-b",experimentId:experiment.experimentId,revision:1,
    requestId:"rehearse-3",candidateRef:{...ref("candidate","x"),businessId:"business-b"},dependenciesRef:{...ref("dependencies","x"),businessId:"business-b"},contractRef:{...ref("contract","x"),businessId:"business-b"},
    fixtureRef:{...ref("fixture","x"),businessId:"business-b"},expectedAnswersRef:{...ref("answers","x"),businessId:"business-b"},heldReason:"Unavailable."})).toThrow(/unavailable/i);
});

it("serves the actual local dashboard endpoint with scope-safe read and idempotent save", async () => {
  const home = mkdtempSync(join(tmpdir(),"mako-experiment-route-")); homes.push(home); vi.stubEnv("ARCHIPELAGO_HOME",home);
  const verifiedScope = {ownerId:"owner-fixture",workspaceId:"main",businessId:"business-a",authorizationRevision:"auth-v1",businessReference:"business-record-v1"};
  server = createDashboardServer({privateExperimentScopeResolver:async () => verifiedScope});
  await new Promise<void>(resolve => server!.listen(0,"127.0.0.1",resolve));
  const address = server.address(); if (!address || typeof address === "string") throw Error("Missing local server.");
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (body:object, requestOrigin=origin) => fetch(origin+"/api/private-experiments",{method:"POST",headers:{origin:requestOrigin,"content-type":"application/json"},body:JSON.stringify(body)});
  const revise = (body:object) => fetch(origin+"/api/private-experiments/revision",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
  const empty = await fetch(origin+"/api/private-experiments?workspaceId=main&businessId=business-a");
  expect(empty.status).toBe(200); expect(await empty.json()).toEqual({availability:"unavailable",experiments:[]});
  const saved = await post(input); expect(saved.status).toBe(201); const plan = await saved.json();
  const listed = await (await fetch(origin+"/api/private-experiments?workspaceId=main&businessId=business-a")).json();
  expect(listed).toMatchObject({availability:"available",experiments:[{experimentId:plan.experimentId,revision:1,hypothesis:input.hypothesis}]});
  expect(await (await post(input)).json()).toMatchObject({experimentId:plan.experimentId,revision:1,hypothesis:input.hypothesis});
  const loaded = await fetch(origin+`/api/private-experiments?workspaceId=main&businessId=business-a&experimentId=${plan.experimentId}`);
  expect(await loaded.json()).toMatchObject({availability:"available",experiment:{experimentId:plan.experimentId,revision:1,hypothesis:input.hypothesis}});
  const changed = await revise({workspaceId:"main",businessId:"business-a",experimentId:plan.experimentId,expectedRevision:1,
    revision:{...input,requestId:"route-revision",hypothesis:"A revised synthetic parsing hypothesis."}});
  expect(changed.status).toBe(201);
  expect(await changed.json()).toMatchObject({experimentId:plan.experimentId,revision:2,hypothesis:"A revised synthetic parsing hypothesis."});
  const replayed = await revise({workspaceId:"main",businessId:"business-a",experimentId:plan.experimentId,expectedRevision:1,
    revision:{...input,requestId:"route-revision",hypothesis:"A revised synthetic parsing hypothesis."}});
  expect(replayed.status).toBe(201);
  expect(await replayed.json()).toMatchObject({experimentId:plan.experimentId,revision:2,hypothesis:"A revised synthetic parsing hypothesis."});
  const stale = await revise({workspaceId:"main",businessId:"business-a",experimentId:plan.experimentId,expectedRevision:1,
    revision:{...input,requestId:"stale-route-revision",hypothesis:"This stale revision must not replace revision two."}});
  expect(stale.status).toBe(400);
  expect((await stale.json()).error).toMatch(/unavailable or invalid/i);
  const originalRevision = await fetch(origin+`/api/private-experiments?workspaceId=main&businessId=business-a&experimentId=${plan.experimentId}&revision=1`);
  expect(originalRevision.status).toBe(200);
  expect(await originalRevision.json()).toMatchObject({availability:"available",experiment:{revision:1,hypothesis:input.hypothesis}});
  const currentRevision = await fetch(origin+`/api/private-experiments?workspaceId=main&businessId=business-a&experimentId=${plan.experimentId}`);
  expect(await currentRevision.json()).toMatchObject({availability:"available",experiment:{revision:2,hypothesis:"A revised synthetic parsing hypothesis."}});
  expect((await fetch(origin+`/api/private-experiments?workspaceId=other&businessId=business-a&experimentId=${plan.experimentId}`)).status).toBe(403);
  expect((await fetch(origin+`/api/private-experiments?workspaceId=main&businessId=business-a`,{headers:{"x-mako-forwarded":"1"}})).status).toBe(403);
  expect((await post({...input,workspaceId:"other",requestId:"cross-scope"})).status).toBe(403);
  expect((await revise({workspaceId:"other",businessId:"business-a",experimentId:plan.experimentId,expectedRevision:2,revision:{...input,requestId:"cross-scope-revision"}})).status).toBe(403);
  const rehearsal = {workspaceId:"other",businessId:"business-a",experimentId:plan.experimentId,revision:2,requestId:"cross-scope-rehearsal"};
  expect((await fetch(origin+"/api/private-experiments/rehearsal",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(rehearsal)})).status).toBe(403);
  expect((await post({...input,requestId:"cross-origin"},"https://evil.example.invalid")).status).toBe(403);
});

it("denies every read and write when no verified Owner/Business resolver is wired", async () => {
  const home = mkdtempSync(join(tmpdir(),"mako-experiment-denied-")); homes.push(home); vi.stubEnv("ARCHIPELAGO_HOME",home);
  server = createDashboardServer(); await new Promise<void>(resolve => server!.listen(0,"127.0.0.1",resolve));
  const address = server.address(); if (!address || typeof address === "string") throw Error("Missing local server.");
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path:string,body:object) => fetch(origin+path,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
  expect((await fetch(origin+"/api/private-experiments?workspaceId=main&businessId=business-a")).status).toBe(403);
  expect((await post("/api/private-experiments",input)).status).toBe(403);
  expect((await post("/api/private-experiments/revision",{workspaceId:"main",businessId:"business-a",experimentId:"missing",expectedRevision:1,revision:input})).status).toBe(403);
  expect((await post("/api/private-experiments/rehearsal",{workspaceId:"main",businessId:"business-a",experimentId:"missing",revision:1,requestId:"denied"})).status).toBe(403);
  expect(readdirSync(home)).toEqual([]);
});

it("rejects noncanonical scope returned by the injected authority before store access", async () => {
  const home = mkdtempSync(join(tmpdir(),"mako-experiment-invalid-scope-")); homes.push(home); vi.stubEnv("ARCHIPELAGO_HOME",home);
  server = createDashboardServer({privateExperimentScopeResolver:async () => ({ownerId:"owner-fixture",workspaceId:"main",businessId:" business-a",
    authorizationRevision:"auth-v1",businessReference:"business-record-v1"})});
  await new Promise<void>(resolve => server!.listen(0,"127.0.0.1",resolve));
  const address = server.address(); if (!address || typeof address === "string") throw Error("Missing local server.");
  const response = await fetch(`http://127.0.0.1:${address.port}/api/private-experiments?workspaceId=main&businessId=business-a`);
  expect(response.status).toBe(403);
  expect(readdirSync(home)).toEqual([]);
});

it("rejects fresh held rehearsals against a superseded revision while keeping accepted replays and same-ID conflicts", () => {
  const home = mkdtempSync(join(tmpdir(),"mako-held-rehearsal-stale-")); homes.push(home); vi.stubEnv("ARCHIPELAGO_HOME",home);
  const experiment = createPrivateExperiment({...input,requestId:"stale-rehearsal-plan"},1_800_000_000_000);
  const rehearsalFor = (revision:number, requestId:string, heldReason = "Restricted runtime is unavailable for this host.") => ({
    workspaceId:"main",businessId:"business-a",experimentId:experiment.experimentId,revision,requestId,
    candidateRef:ref("candidate","sha256-candidate"),dependenciesRef:ref("dependencies","deps-v1"),contractRef:ref("contract","sha256-contract"),
    fixtureRef:ref("fixture","fixture-set-v1"),expectedAnswersRef:ref("expected-answers","expected-v1"),heldReason});
  const accepted = recordHeldRehearsal(rehearsalFor(1,"rehearse-rev1"),1_800_000_000_100);
  revisePrivateExperiment("main","business-a",experiment.experimentId,1,{...input,requestId:"rev-2",hypothesis:"Refined hypothesis."},1_800_000_000_200);
  // A fresh request against the superseded revision must be refused, not held as current evidence.
  expect(() => recordHeldRehearsal(rehearsalFor(1,"rehearse-rev1-fresh"),1_800_000_000_300)).toThrow(/changed/i);
  expect(readPrivateExperiment("main","business-a",experiment.experimentId,1)?.rehearsal).toEqual(accepted);
  // The accepted replay of revision 1 still returns the saved record after the revision change.
  expect(recordHeldRehearsal(rehearsalFor(1,"rehearse-rev1"),1_800_000_000_400)).toEqual(accepted);
  // Same request identity with changed intent is a conflict.
  expect(() => recordHeldRehearsal(rehearsalFor(1,"rehearse-rev1","Changed reason."),1_800_000_000_400)).toThrow(/conflict/i);
  // A new rehearsal against the current revision works.
  const current = recordHeldRehearsal(rehearsalFor(2,"rehearse-rev2"),1_800_000_000_500);
  expect(current).toMatchObject({revision:2,status:"held",availability:"unavailable"});
  expect(readPrivateExperiment("main","business-a",experiment.experimentId)?.rehearsal).toEqual(current);
});

it("enforces the original expiry: expired plans are marked, accept no new revision or rehearsal, and keep idempotent replays", () => {
  const home = mkdtempSync(join(tmpdir(),"mako-experiment-expired-")); homes.push(home); vi.stubEnv("ARCHIPELAGO_HOME",home);
  const shortLived = {...input,requestId:"expiring-plan",expiresAt:1_700_000_000_000};
  const experiment = createPrivateExperiment(shortLived,1_699_000_000_000);
  expect(experiment).toMatchObject({expired:false,remainingMs:1_000_000_000});
  const rehearsal = {workspaceId:"main",businessId:"business-a",experimentId:experiment.experimentId,revision:1,requestId:"expiring-rehearsal",
    candidateRef:ref("candidate","sha256-candidate"),dependenciesRef:ref("dependencies","deps-v1"),contractRef:ref("contract","sha256-contract"),
    fixtureRef:ref("fixture","fixture-set-v1"),expectedAnswersRef:ref("expected-answers","expected-v1"),heldReason:"Restricted runtime is unavailable for this host."};
  const held = recordHeldRehearsal(rehearsal,1_699_000_000_500);
  // Reads use the wall clock, which is past this fixture expiry.
  expect(readPrivateExperiment("main","business-a",experiment.experimentId)).toMatchObject({expired:true,remainingMs:0,
    nextPermittedStep:expect.stringMatching(/expiry has passed/),rehearsal:held});
  expect(() => revisePrivateExperiment("main","business-a",experiment.experimentId,1,{...shortLived,requestId:"late-revision",hypothesis:"Changed after expiry."},1_700_000_000_500))
    .toThrow(/expired/i);
  expect(() => recordHeldRehearsal({...rehearsal,requestId:"late-rehearsal"},1_700_000_000_600)).toThrow(/expired/i);
  expect(readPrivateExperiment("main","business-a",experiment.experimentId)).toMatchObject({revision:1,hypothesis:input.hypothesis});
  // Idempotent replays of already-accepted requests return the saved record without new writes.
  expect(recordHeldRehearsal(rehearsal,1_700_000_000_700)).toEqual(held);
  expect(createPrivateExperiment(shortLived,1_699_000_000_000)).toMatchObject({experimentId:experiment.experimentId,revision:1});
  expect(() => createPrivateExperiment({...shortLived,requestId:"already-expired"},1_700_000_000_000)).toThrow(/expiry/i);
});
