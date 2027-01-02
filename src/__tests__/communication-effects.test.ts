import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideCommunication, revokeCommunication } from "../commerce/communication-mandate.js";
import { withSalesLock } from "../dispatch-lock.js";
import { queueCommunicationEffect, dispatchCommunicationEffect, reconcileCommunicationEffect, communicationEffects } from "../commerce/communication-effects.js";

const homes:string[]=[];
afterEach(()=>{vi.unstubAllEnvs(); for(const h of homes.splice(0))rmSync(h,{recursive:true,force:true});});
function setup(){
  const home=mkdtempSync(join(tmpdir(),"mako-effects-")); homes.push(home); vi.stubEnv("ARCHIPELAGO_HOME",home);
  decideCommunication({businessId:"business",seller:"seller@example.com",offerId:"offer",recipients:["buyer@example.net"],
    channel:"email",classes:["reply","follow-up"],maxPerRecipient:2,windowHours:24,maxPerWindow:2,expiresAt:Date.now()+86400000},0,true);
  const spec={businessId:"business",seller:"seller@example.com",offerId:"offer",recipient:"buyer@example.net",
    messageClass:"reply" as const,mailbox:"seller@example.com",threadId:"thread",replyId:"incoming",slot:"reply:incoming",
    subject:"Re: Question",body:"The input is CSV. Reply stop to opt out."};
  const evidence={...spec,channel:"email",permission:"confirmed",lawful:true,platformAllowed:true,
    disclosure:true,owned:true,optedOut:false,termsUnchanged:true,fundsAvailable:true,lockdownClear:true};
  const resolve=()=>evidence;
  return {home,spec,evidence,resolve};
}
it("rechecks permission after queueing and never sends a withdrawn reply",async()=>{
  const {home,spec,evidence,resolve}=setup();
  const effect=queueCommunicationEffect(spec,resolve);
  evidence.optedOut=true;
  const send=vi.fn(async()=>({id:"sent",threadId:"thread"}));
  await withSalesLock(home,async lease=>{
    await expect(dispatchCommunicationEffect(lease,effect.id,resolve,send)).rejects.toThrow();
  });
  expect(send).not.toHaveBeenCalled();
  expect(communicationEffects()[0].state).toBe("blocked");
});
it("pins revisions and invalidates replaced drafts",async()=>{
  const {home,spec,resolve}=setup();
  const first=queueCommunicationEffect(spec,resolve);
  const replacement=queueCommunicationEffect({...spec,body:"The supported input is a CSV. Reply stop to opt out."},resolve);
  expect(replacement.id).not.toBe(first.id);
  const send=vi.fn(async()=>({id:"sent",threadId:"thread"}));
  decideCommunication({businessId:"business",seller:"seller@example.com",offerId:"offer",recipients:["buyer@example.net"],
    channel:"email",classes:["reply","follow-up"],maxPerRecipient:2,windowHours:24,maxPerWindow:2,expiresAt:Date.now()+86400000},1,true);
  await withSalesLock(home,async lease=>{
    await expect(dispatchCommunicationEffect(lease,first.id,resolve,send)).rejects.toThrow();
    await expect(dispatchCommunicationEffect(lease,replacement.id,resolve,send)).rejects.toThrow();
  });
  expect(send).not.toHaveBeenCalled();
  expect(communicationEffects().map(e=>e.state)).toEqual(["blocked","superseded"]);
});

it("reconciles an uncertain send by the original identity without resending",async()=>{
  const {home,spec,resolve}=setup();
  const effect=queueCommunicationEffect(spec,resolve);
  const send=vi.fn(async()=>{throw Error("timeout");});
  await withSalesLock(home,async lease=>{
    await expect(dispatchCommunicationEffect(lease,effect.id,resolve,send)).rejects.toThrow("timeout");
    await expect(dispatchCommunicationEffect(lease,effect.id,resolve,send)).rejects.toThrow();
    expect((await reconcileCommunicationEffect(lease,effect.id,async()=>null)).state).toBe("unconfirmed");
    const confirm=vi.fn(async()=>({id:"provider-id",threadId:"thread"}));
    expect((await reconcileCommunicationEffect(lease,effect.id,confirm)).state).toBe("sent");
    expect(confirm).toHaveBeenCalledWith(spec,effect.id);
  });
  expect(send).toHaveBeenCalledTimes(1);
});

it("records and forwards the coordinator epoch at the external send boundary",async()=>{
  const {home,spec,resolve}=setup();
  const effect=queueCommunicationEffect(spec,resolve);
  const hostFence=vi.fn(async(operationId:string,digest:string)=>({
    hostId:"mako-primary",bootId:"boot-a",epoch:42,operationId,digest,
  }));
  const permit={hostId:"mako-primary",bootId:"boot-a",epoch:42,operationId:effect.id,digest:"0".repeat(64)};
  hostFence.mockImplementationOnce(async(operationId,digest)=>({...permit,operationId,digest}));
  const send=vi.fn(async()=>({id:"sent",threadId:"thread"}));
  await withSalesLock(home,async lease=>{
    await dispatchCommunicationEffect(lease,effect.id,resolve,send,hostFence);
  });
  expect(hostFence).toHaveBeenCalledWith(effect.id,expect.stringMatching(/^[a-f0-9]{64}$/));
  const sentPermit=send.mock.calls[0]?.[2];
  expect(sentPermit).toMatchObject({hostId:permit.hostId,bootId:permit.bootId,epoch:permit.epoch,operationId:effect.id,
    digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
  expect(communicationEffects()[0]).toMatchObject({hostId:"mako-primary",hostBootId:"boot-a",hostEpoch:42});
});

it("does not send when the coordinator cannot admit the host epoch",async()=>{
  const {home,spec,resolve}=setup();
  const effect=queueCommunicationEffect(spec,resolve);
  const hostFence=vi.fn(async()=>{throw new Error("coordinator partition");});
  const send=vi.fn(async()=>({id:"sent",threadId:"thread"}));
  await withSalesLock(home,async lease=>{
    await expect(dispatchCommunicationEffect(lease,effect.id,resolve,send,hostFence)).rejects.toThrow("coordinator partition");
    await expect(dispatchCommunicationEffect(lease,effect.id,resolve,send,hostFence)).rejects.toThrow(/cannot be dispatched/i);
  });
  expect(hostFence).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect(communicationEffects()[0]).toMatchObject({id:effect.id,state:"unconfirmed",hostId:null,hostBootId:null,hostEpoch:null});
});

it("counts in-flight and uncertain effects against the window",async()=>{
  const {home,spec,resolve}=setup();
  const a=queueCommunicationEffect(spec,resolve);
  const b=queueCommunicationEffect({...spec,slot:"reply:second",replyId:"second"},resolve);
  const c=queueCommunicationEffect({...spec,slot:"reply:third",replyId:"third"},resolve);
  const send=vi.fn(async()=>{throw Error("timeout");});
  await withSalesLock(home,async lease=>{
    await expect(dispatchCommunicationEffect(lease,a.id,resolve,send)).rejects.toThrow("timeout");
    await expect(dispatchCommunicationEffect(lease,b.id,resolve,send)).rejects.toThrow("timeout");
    await expect(dispatchCommunicationEffect(lease,c.id,resolve,send)).rejects.toThrow();
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(communicationEffects().find(e=>e.id===c.id)?.state).toBe("blocked");
});
it("invalidates an earlier draft even when its replacement is denied",async()=>{
  const {home,spec,evidence,resolve}=setup();
  const first=queueCommunicationEffect(spec,resolve);
  evidence.termsUnchanged=false;
  expect(()=>queueCommunicationEffect({...spec,body:"An unapproved new promise."},resolve)).toThrow();
  evidence.termsUnchanged=true;
  const send=vi.fn(async()=>({id:"sent",threadId:"thread"}));
  await withSalesLock(home,async lease=>{
    await expect(dispatchCommunicationEffect(lease,first.id,resolve,send)).rejects.toThrow();
  });
  expect(send).not.toHaveBeenCalled();
  expect(communicationEffects()[0].state).toBe("superseded");
});
