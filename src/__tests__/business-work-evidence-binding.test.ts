import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindBusinessWorkReceipt, createBusinessWorkEvidenceStore } from "../commerce/business-work-evidence-binding.js";
import type { BusinessEffectBinding, WorkClaim } from "../commerce/work-claims.js";
import { capabilityScopeDigest, type CapabilityScope, type VerifiedCapabilityOutcome } from "../commerce/agent-capabilities.js";
import type { Job } from "../state/jobs.js";

const scope:CapabilityScope={agentId:"mira",businessId:"store-a",task:"catalog:audit",capabilityVersion:"catalog-audit-v3",
  riskClass:"customer",policyVersion:"policy-v2",dataRevision:"source-r7",route:"business-work",provider:"openai",model:"gpt-6-luna"};
const claim:WorkClaim={key:"work-8",businessId:"store-a",subject:{kind:"catalog",id:"batch-3"},action:"audit",revision:"source-r7",
  eligible:["mira"],claimant:"mira",generation:4,expiresAt:null,state:"completed",jobId:"commercial-work-8",effectId:"effect-8",
  progress:"done",output:"Verified catalog report.",outputSha256:"",contract:undefined};
const job:Pick<Job,"id"|"state"|"output"|"capabilityScopeJson"|"executionOrigin">={id:claim.jobId, state:"succeeded",
  output:claim.output,capabilityScopeJson:JSON.stringify(scope),executionOrigin:"live"};
const binding:BusinessEffectBinding&{effectId:string}={effectId:claim.effectId,provider:"openai",account:"merchant-a",
  operationId:"operation-12",reservationId:"reservation-5",executorId:"mira",intentHash:"a".repeat(64)};
const receipt={version:1,origin:"live",agentId:"mira",businessId:"store-a",workKey:"work-8",effectId:"effect-8",generation:4,
  jobId:"commercial-work-8",reference:"receipt-12",operationId:"operation-12",reservationId:"reservation-5",provider:"openai",
  account:"merchant-a",executorId:"mira",intentHash:"a".repeat(64),scopeDigest:capabilityScopeDigest(scope),
  qualityDigest:"8a7311e7b2e162b408e3ba6948140d5a81774f0c551758685f8f59e4fa299451"};
const effect={effectId:claim.effectId,generation:claim.generation,state:"confirmed" as const,receipt:JSON.stringify(receipt)};
const withReceipt=(change:Record<string,unknown>)=>({effect:{...effect,receipt:JSON.stringify({...receipt,...change})}});

describe("bindBusinessWorkReceipt",()=>{
  it("links the exact accepted work, pinned scope and confirmed operation identity without verified facts",()=>{
    const result=bindBusinessWorkReceipt({agentId:"mira",claim,scope,job,effect,binding});
    expect(result).toMatchObject({
      status:"unverified-evidence-reference",outcomeId:"effect-8:4",effectId:"effect-8",generation:4,jobId:"commercial-work-8",
      workKey:"work-8",businessId:"store-a",reference:"receipt-12",operationId:"operation-12",reservationId:"reservation-5",
      provider:"openai",account:"merchant-a",executorId:"mira",intentHash:"a".repeat(64),
      scopeDigest:capabilityScopeDigest(scope),qualityDigest:"8a7311e7b2e162b408e3ba6948140d5a81774f0c551758685f8f59e4fa299451",
    });
    expect(result?.evidenceDigest).toMatch(/^[a-f0-9]{64}$/);
    for (const field of ["scope","accepted","settled","reversed","currency","costCurrency","revenueNanos","costNanos","ownerCorrection"])
      expect(result).not.toHaveProperty(field);
  });

  it("is not assignable to a verified capability outcome",()=>{
    const result=bindBusinessWorkReceipt({agentId:"mira",claim,scope,job,effect,binding});
    expect(result).toBeDefined();
    // @ts-expect-error an evidence reference carries no settlement or cost facts
    const verified: VerifiedCapabilityOutcome = result!;
    void verified;
  });

  it.each([
    ["Agent",{agentId:"lee"}],
    ["Business",{claim:{...claim,businessId:"store-b"}}],
    ["work generation",{effect:{...effect,generation:claim.generation+1}}],
    ["Job",{job:{...job,id:"commercial-work-other"}}],
    ["task",{scope:{...scope,task:"catalog:publish"}}],
    ["capability revision",{scope:{...scope,capabilityVersion:"catalog-audit-v4"}}],
    ["risk class",{scope:{...scope,riskClass:"financial" as const}}],
    ["policy revision",{scope:{...scope,policyVersion:"policy-v3"}}],
    ["data revision",{scope:{...scope,dataRevision:"source-other"}}],
    ["operation",{binding:{...binding,operationId:"operation-other"}}],
    ["executor",{binding:{...binding,executorId:"lee"}}],
    ["intent digest",{binding:{...binding,intentHash:"b".repeat(64)}}],
    ["receipt",{effect:{...effect,receipt:JSON.stringify({...receipt,reference:""})}}],
    ["stale generation receipt",withReceipt({generation:3})],
    ["receipt generation",withReceipt({generation:5})],
    ["reservation",{binding:{...binding,reservationId:"reservation-other"}}],
    ["receipt reservation",withReceipt({reservationId:"reservation-other"})],
    ["missing receipt reservation",withReceipt({reservationId:undefined})],
    ["provider",{binding:{...binding,provider:"other-provider"}}],
    ["receipt provider",withReceipt({provider:"other-provider"})],
    ["account",{binding:{...binding,account:"merchant-b"}}],
    ["receipt account",withReceipt({account:"merchant-b"})],
    ["receipt executor",withReceipt({executorId:"lee"})],
    ["receipt scope digest",withReceipt({scopeDigest:"0".repeat(64)})],
    ["receipt scope digest for another scope",withReceipt({scopeDigest:capabilityScopeDigest({...scope,task:"catalog:publish"})})],
    ["pinned Job scope",{job:{...job,capabilityScopeJson:JSON.stringify({...scope,policyVersion:"policy-v3"})}}],
    ["receipt quality",withReceipt({qualityDigest:"0".repeat(64)})],
  ])("rejects a mismatched %s",(_name,change)=>{
    expect(bindBusinessWorkReceipt({agentId:"mira",claim,scope,job,effect,binding,...change})).toBeUndefined();
  });

  it.each([
    ["fixture provider",{binding:{...binding,provider:"fixture"}}],
    ["fixture receipt origin",withReceipt({origin:"fixture"})],
    ["missing receipt origin",withReceipt({origin:undefined})],
    ["fixture Job origin",{job:{...job,executionOrigin:"fixture" as const}}],
  ])("rejects %s",(_name,change)=>{
    expect(bindBusinessWorkReceipt({agentId:"mira",claim,scope,job,effect,binding,...change})).toBeUndefined();
  });

  it.each([
    ["agent with whitespace",{agentId:"mira ",claim:{...claim,claimant:"mira "},scope:{...scope,agentId:"mira "}}],
    ["agent with newline",{agentId:"mira\n",claim:{...claim,claimant:"mira\n"},scope:{...scope,agentId:"mira\n"}}],
    ["Job id with space",{job:{...job,id:"commercial work 8"},claim:{...claim,jobId:"commercial work 8"}}],
    ["work key with slash",{claim:{...claim,key:"work/8"}}],
    ["effect id with slash",{claim:{...claim,effectId:"effect/8"},effect:{...effect,effectId:"effect/8"},binding:{...binding,effectId:"effect/8"}}],
    ["empty effect id",{claim:{...claim,effectId:""},effect:{...effect,effectId:""},binding:{...binding,effectId:""}}],
    ["provider with space",{binding:{...binding,provider:"open ai"}}],
    ["account with leading space",{binding:{...binding,account:" merchant-a"}}],
    ["operation with slash",{binding:{...binding,operationId:"operation/12"}}],
    ["reservation with space",{binding:{...binding,reservationId:"reservation 5"}}],
    ["empty reservation",{binding:{...binding,reservationId:""}}],
    ["overlong reservation",{binding:{...binding,reservationId:"r".repeat(129)}}],
    ["reference with space",withReceipt({reference:"receipt 12"})],
    ["reference with trailing newline",withReceipt({reference:"receipt-12\n"})],
    ["non-integer generation",{claim:{...claim,generation:4.5},effect:{...effect,generation:4.5},
      ...withReceipt({generation:4.5})}],
    ["zero generation",{claim:{...claim,generation:0},effect:{...effect,generation:0},
      ...withReceipt({generation:0})}],
    ["negative generation",{claim:{...claim,generation:-1},effect:{...effect,generation:-1},
      ...withReceipt({generation:-1})}],
  ])("rejects noncanonical or invalid identity: %s",(_name,change)=>{
    expect(bindBusinessWorkReceipt({agentId:"mira",claim,scope,job,effect,binding,...change})).toBeUndefined();
  });

  it("rejects unresolved or not-dispatched effect records",()=>{
    expect(bindBusinessWorkReceipt({agentId:"mira",claim,scope,job,effect:{...effect,state:"unknown"},binding})).toBeUndefined();
    expect(bindBusinessWorkReceipt({agentId:"mira",claim,scope,job,effect:{...effect,state:"not-dispatched"},binding})).toBeUndefined();
  });
});

describe("durable business work evidence references",()=>{
  it("persists and reads back the same identity-only reference after reopening the injected database",()=>{
    const home=mkdtempSync(join(tmpdir(),"business-work-evidence-"));
    const path=join(home,"evidence.sqlite");
    try {
      const firstDb=new Database(path);
      const firstStore=createBusinessWorkEvidenceStore(firstDb);
      const stored=firstStore.record({agentId:"mira",claim,scope,job,effect,binding});
      expect(stored).toMatchObject({version:1,status:"unverified-evidence-reference",outcomeId:"effect-8:4",generation:4,
        reference:"receipt-12",operationId:"operation-12",scopeDigest:capabilityScopeDigest(scope)});
      expect(stored).not.toHaveProperty("receipt");
      const persisted=firstDb.prepare("SELECT * FROM business_work_evidence_references").get();
      for (const field of ["receipt","output","settled","reversed","revenue_nanos","cost_nanos"])
        expect(persisted).not.toHaveProperty(field);
      firstDb.close();

      const reopenedDb=new Database(path);
      const reopenedStore=createBusinessWorkEvidenceStore(reopenedDb);
      expect(reopenedStore.get("effect-8:4")).toEqual(stored);
      expect(reopenedStore.record({agentId:"mira",claim,scope,job,effect,binding})).toEqual(stored);
      reopenedDb.close();
    } finally {
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("rejects reuse of a provider operation by a different effect generation",()=>{
    const db=new Database(":memory:");
    try {
      const store=createBusinessWorkEvidenceStore(db);
      expect(store.record({agentId:"mira",claim,scope,job,effect,binding})).toBeDefined();
      const nextClaim={...claim,generation:5};
      const changed={operationId:"different-operation",reference:"different-receipt"};
      expect(store.record({agentId:"mira",claim:nextClaim,scope,job,
        effect:{...effect,generation:5,receipt:JSON.stringify({...receipt,...changed,generation:5})},
        binding:{...binding,operationId:changed.operationId}})).toBeUndefined();
      const nextEffect={...effect,generation:5,receipt:JSON.stringify({...receipt,generation:5})};
      expect(store.record({agentId:"mira",claim:nextClaim,scope,job,effect:nextEffect,binding})).toBeUndefined();
      expect(store.get("effect-8:5")).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("rejects a conflicting revision for an already recorded effect generation",()=>{
    const db=new Database(":memory:");
    try {
      const store=createBusinessWorkEvidenceStore(db);
      expect(store.record({agentId:"mira",claim,scope,job,effect,binding})).toBeDefined();
      const changedScope={...scope,dataRevision:"source-r8"};
      const changedClaim={...claim,revision:"source-r8"};
      const changedJob={...job,capabilityScopeJson:JSON.stringify(changedScope)};
      const changedReceipt={...receipt,scopeDigest:capabilityScopeDigest(changedScope)};
      expect(store.record({agentId:"mira",claim:changedClaim,scope:changedScope,job:changedJob,effect:{...effect,
        receipt:JSON.stringify(changedReceipt)},binding})).toBeUndefined();
      expect(store.get("effect-8:4")).toEqual(bindBusinessWorkReceipt({agentId:"mira",claim,scope,job,effect,binding}));
    } finally {
      db.close();
    }
  });

  it.each(["unknown","not-dispatched"] as const)("does not persist an %s effect state",state=>{
    const db=new Database(":memory:");
    try {
      const store=createBusinessWorkEvidenceStore(db);
      expect(store.record({agentId:"mira",claim,scope,job,effect:{...effect,state},binding})).toBeUndefined();
      expect(store.get("effect-8:4")).toBeUndefined();
    } finally {
      db.close();
    }
  });
});


it("preserves the host database schema version",()=>{
  const db=new Database(":memory:");
  try {
    db.pragma("user_version=19");
    createBusinessWorkEvidenceStore(db);
    expect(db.pragma("user_version",{simple:true})).toBe(19);
  } finally { db.close(); }
});
