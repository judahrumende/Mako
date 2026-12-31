import {expect,it,vi} from "vitest";
import {operationStore} from "../../commerce/commercial-store.js";
import {cloneRequests} from "../../commerce/clone-requests.js";
import {reconcileCloneProvisioning} from "../../commerce/clone-provisioning.js";
import * as managed from "../../commerce/managed-agent.js";

vi.mock("../../commerce/commercial-mandate.js",async original=>({...await original<typeof import("../../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));
vi.mock("../../commerce/growth-service.js",async original=>({...await original<typeof import("../../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../../inference/openai-session.js",async original=>({...await original<typeof import("../../inference/openai-session.js")>(),openAiStatus:()=>({connected:true}),openAiKey:()=>"fixture"}));
vi.mock("../../inference/chatgpt-session.js",async original=>({...await original<typeof import("../../inference/chatgpt-session.js")>(),chatGptStatus:()=>({connected:true})}));

const phase=process.env.CLONE_RECOVERY_PHASE;
const business=process.env.CLONE_RECOVERY_BUSINESS!;
const manager=process.env.CLONE_RECOVERY_MANAGER!;
const requestId=process.env.CLONE_RECOVERY_REQUEST!;
const peerId=process.env.CLONE_RECOVERY_PEER!;
const now=Number(process.env.CLONE_RECOVERY_NOW);

const allocations=()=>operationStore(false,db=>db.prepare(
  "SELECT agent,manager,ceiling FROM managed_allocations ORDER BY agent").all());

it.skipIf(!phase)("reconciles a confirmed publication after process restart",async()=>{
  expect(phase).toBe("reconcile");
  const request=cloneRequests.read(manager,business,requestId);
  expect(request).toMatchObject({state:"blocked",peerId});
  const peer=managed.managedAgent(peerId);
  expect(peer).toMatchObject({state:"active",origin:{kind:"clone",id:requestId}});
  expect(managed.managedIdentityConfirmed(peer!)).toBe(true);
  expect(managed.managedReportingCurrent(peer!)).toBe(true);
  const before=allocations();
  expect(before).toEqual(expect.arrayContaining([
    expect.objectContaining({agent:peerId,manager})
  ]));

  const recovered=await reconcileCloneProvisioning(now+1);
  expect(recovered).toMatchObject([{state:"active",peerId}]);
  expect(cloneRequests.read(manager,business,requestId)).toMatchObject({state:"active",peerId});
  expect(allocations()).toEqual(before);
  expect(managed.managedAgents().filter(agent=>agent.origin.kind==="clone"&&agent.origin.id===requestId))
    .toHaveLength(1);
});
