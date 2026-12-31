import {existsSync} from "node:fs";
import {expect,it,vi} from "vitest";
import * as localConfig from "../../local-config.js";
import {agentDirectory} from "../../fleet-paths.js";
import {operationStore} from "../../commerce/commercial-store.js";
import {cloneRequests} from "../../commerce/clone-requests.js";
import {reconcileCloneProvisioning} from "../../commerce/clone-provisioning.js";
import {managedAgent,managedIdentityConfirmed} from "../../commerce/managed-agent.js";

vi.mock("../../commerce/commercial-mandate.js",async original=>({...await original<typeof import("../../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));
vi.mock("../../commerce/growth-service.js",async original=>({...await original<typeof import("../../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));

const business=process.env.CLONE_UNCERTAIN_BUSINESS;
const manager=process.env.CLONE_UNCERTAIN_MANAGER;
const requestId=process.env.CLONE_UNCERTAIN_REQUEST;
const peerId=process.env.CLONE_UNCERTAIN_PEER;
const expiredAt=Number(process.env.CLONE_UNCERTAIN_EXPIRED_AT);
const expectedAllocation=JSON.parse(process.env.CLONE_UNCERTAIN_ALLOCATION??"null") as
  {agent:string;manager:string;ceiling:number}|null;

it.skipIf(!business||!manager||!requestId||!peerId||!expectedAllocation)(
  "keeps an unconfirmed publication blocked after restart without retrying publication",async()=>{
    const publication=vi.spyOn(localConfig,"createManagedConfiguredAgent");
    const readAllocation=()=>operationStore(false,db=>db.prepare<[string],{agent:string;manager:string;ceiling:number}>(
      "SELECT agent,manager,ceiling FROM managed_allocations WHERE agent=?").get(peerId!));
    expect(existsSync(agentDirectory(peerId!))).toBe(true);
    expect(managedIdentityConfirmed(managedAgent(peerId!)!)).toBe(false);
    expect(readAllocation()).toEqual(expectedAllocation);

    await reconcileCloneProvisioning(expiredAt);

    expect(cloneRequests.read(manager!,business!,requestId!)).toMatchObject({
      state:"blocked",reason:expect.stringContaining("unconfirmed publication")
    });
    expect(publication).not.toHaveBeenCalled();
    expect(readAllocation()).toEqual(expectedAllocation);
    expect(managedIdentityConfirmed(managedAgent(peerId!)!)).toBe(false);
  });
