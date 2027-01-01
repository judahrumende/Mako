import {expect,it} from "vitest";
import {decisionSchedule, evaluateDecision,commercialAccessForCohorts,chooseCohorts,correctiveReplyOutcome,correctiveObservations,
  recordCorrectiveEvidence,attestCorrectiveEvidence,readCorrectiveEvidence} from "../commerce/commercial-decisions.js";
import {selectCorrectiveExperiment,assessCorrectiveExperiment,correctiveReviewRemainsCurrent}
  from "../commerce/commercial-corrective-experiment.js";
import {correctiveControlCopyTemplateHash} from "../commerce/commercial-corrective-experiment.js";
import {commercialDraftExperiment} from "../commerce/commercial-offer-policy.js";
import {verifyCorrectiveBaseline} from "../commerce/commercial-decisions.js";
import {createHash} from "node:crypto";
import Database from "better-sqlite3";

const hour=3600000;
it("verifies a complete equal-duration baseline only from exact sent proposals and attributable replies",()=>{
  const operations=new Database(":memory:"),sales=new Database(":memory:");
  try{
    operations.exec(`CREATE TABLE portfolio_buyer_keys(key TEXT,buyer TEXT);
      CREATE TABLE portfolio_buyers(id TEXT,owner TEXT,review INTEGER,suppressed INTEGER);
      CREATE TABLE acquisition_observations(business TEXT,buyer TEXT,sourceId TEXT,at INTEGER,relevant INTEGER);`);
    sales.exec(`CREATE TABLE service_proposals(messageId TEXT,revision INTEGER,terms TEXT,leadId TEXT,experimentId INTEGER);
      CREATE TABLE sales_messages(id TEXT,leadId TEXT,state TEXT,sentAt INTEGER,account TEXT,threadId TEXT,subject TEXT,body TEXT);
      CREATE TABLE sales_leads(id TEXT,email TEXT);
      CREATE TABLE sales_replies(id TEXT,leadId TEXT,"from" TEXT,receivedAt INTEGER);
      CREATE TABLE sales_reply_lineage(replyId TEXT,account TEXT,threadId TEXT);
      CREATE TABLE communication_effects(businessId TEXT,seller TEXT,recipient TEXT,slot TEXT,state TEXT,claimedAt INTEGER,
        receipt TEXT,spec TEXT,evidence TEXT);`);
    const buyerIds=Array.from({length:10},(_,i)=>"buyer-"+i);
    for(let i=0;i<10;i++){
      const email=`buyer${i}@example.invalid`,sentAt=1001+i,thread=`thread-${i}`,lead=`lead-${i}`;
      operations.prepare("INSERT INTO portfolio_buyers VALUES(?,?,0,0)").run(buyerIds[i],"b1");
      const key=createHash("sha256").update("email:"+email).digest("hex");
      operations.prepare("INSERT INTO portfolio_buyer_keys VALUES(?,?)").run(key,buyerIds[i]);
      operations.prepare("INSERT INTO acquisition_observations VALUES('b1',?,?,?,1)").run(buyerIds[i],"requests",sentAt-1);
      sales.prepare("INSERT INTO sales_leads VALUES(?,?)").run(lead,email);
      const body="Original approved proposal copy";
      const subject=`Proposal ${i}`;
      sales.prepare("INSERT INTO sales_messages VALUES(?,?,'sent',?,'seller@example.invalid',?,?,?)")
        .run(`message-${i}`,lead,sentAt,thread,subject,body);
      sales.prepare("INSERT INTO service_proposals VALUES(?,1,?,?,41)").run(`message-${i}`,
        JSON.stringify({body,commercialIdentity:{market:"AU",channel:"buyer-requests",offerVersion:"standard",
          controlCopyVersion:"proposal-default-v1",controlCopyTemplateHash:correctiveControlCopyTemplateHash,
          controlCopyHash:createHash("sha256").update(body).digest("hex")}}),lead);
      sales.prepare("INSERT INTO communication_effects VALUES('b1','seller@example.invalid',?,?,'sent',?,?,?,?)").run(email,
        `proposal:message-${i}`,sentAt,JSON.stringify({threadId:thread}),
        JSON.stringify({businessId:"b1",seller:"seller@example.invalid",recipient:email,subject,body}),
        JSON.stringify({introduction:{buyerId:buyerIds[i],permissionRevision:1,permissionExpiresAt:sentAt+60000,sellerBindingRevision:1}}));
      if(i<2){
        sales.prepare("INSERT INTO sales_replies VALUES(?,?,?,?)").run(`reply-${i}`,lead,email,sentAt+10);
        sales.prepare("INSERT INTO sales_reply_lineage VALUES(?,?,?)").run(`reply-${i}`,"seller@example.invalid",thread);
      }
    }
    const baseline={operations,sales,businessId:"b1",trialId:41,source:"requests",
      startedAt:1000,endsAt:1100,now:1200,feedbackWindowMs:100,variable:"message" as const,
      market:"AU",channel:"buyer-requests",offerVersion:"standard",
      controlCopyTemplateHash:correctiveControlCopyTemplateHash};
    expect(verifyCorrectiveBaseline(baseline))
      .toEqual({verified:true,buyerIds,response:2});
    sales.prepare("UPDATE sales_messages SET body='different sent message body' WHERE id='message-0'").run();
    expect(verifyCorrectiveBaseline(baseline).verified).toBe(false);
    sales.prepare("UPDATE sales_messages SET body='Original approved proposal copy' WHERE id='message-0'").run();
    const sentEffect=sales.prepare("SELECT spec FROM communication_effects WHERE slot='proposal:message-0'").get() as {spec:string};
    const mismatchedEffect={...JSON.parse(sentEffect.spec),body:"different effect body"};
    sales.prepare("UPDATE communication_effects SET spec=? WHERE slot='proposal:message-0'").run(JSON.stringify(mismatchedEffect));
    expect(verifyCorrectiveBaseline(baseline).verified).toBe(false);
    sales.prepare("UPDATE communication_effects SET spec=? WHERE slot='proposal:message-0'").run(sentEffect.spec);
    const terms=sales.prepare("SELECT terms FROM service_proposals WHERE messageId='message-0'").get() as {terms:string};
    sales.prepare("UPDATE service_proposals SET terms=? WHERE messageId='message-0'")
      .run(JSON.stringify({...JSON.parse(terms.terms),commercialIdentity:{market:"NZ",channel:"buyer-requests",
        offerVersion:"standard",controlCopyVersion:"proposal-default-v1",
        controlCopyHash:createHash("sha256").update("Original approved proposal copy").digest("hex")}}));
    expect(verifyCorrectiveBaseline(baseline).verified).toBe(false);
    sales.prepare("UPDATE service_proposals SET terms=? WHERE messageId='message-0'").run(terms.terms);
    const tampered={...JSON.parse(terms.terms),commercialIdentity:{...JSON.parse(terms.terms).commercialIdentity,
      controlCopyHash:"0".repeat(64)}};
    sales.prepare("UPDATE service_proposals SET terms=? WHERE messageId='message-0'").run(JSON.stringify(tampered));
    expect(verifyCorrectiveBaseline(baseline).verified).toBe(false);
    sales.prepare("UPDATE service_proposals SET terms=? WHERE messageId='message-0'").run(terms.terms);
    const mixedTemplate={...JSON.parse(terms.terms),commercialIdentity:{...JSON.parse(terms.terms).commercialIdentity,
      controlCopyTemplateHash:"f".repeat(64)}};
    sales.prepare("UPDATE service_proposals SET terms=? WHERE messageId='message-0'").run(JSON.stringify(mixedTemplate));
    expect(verifyCorrectiveBaseline(baseline).verified).toBe(false);
    sales.prepare("UPDATE service_proposals SET terms=? WHERE messageId='message-0'").run(terms.terms);
    const versioned={...JSON.parse(terms.terms),commercialIdentity:{...JSON.parse(terms.terms).commercialIdentity,
      controlCopyVersion:"proposal-default-v2"}};
    sales.prepare("UPDATE service_proposals SET terms=? WHERE messageId='message-0'").run(JSON.stringify(versioned));
    expect(verifyCorrectiveBaseline(baseline).verified).toBe(false);
    sales.prepare("UPDATE service_proposals SET terms=? WHERE messageId='message-0'").run(terms.terms);
    expect(verifyCorrectiveBaseline({...baseline,channel:"marketplace"}).verified).toBe(false);
    expect(verifyCorrectiveBaseline({...baseline,offerVersion:"small"}).verified).toBe(false);
    const alias="shared@example.invalid";
    operations.prepare("INSERT INTO portfolio_buyer_keys VALUES(?,?)")
      .run(createHash("sha256").update("email:"+alias).digest("hex"),"buyer-0");
    sales.prepare("INSERT INTO sales_leads VALUES('alias-lead',?)").run(alias);
    sales.prepare("INSERT INTO sales_messages VALUES('alias-message','alias-lead','sent',1050,'seller@example.invalid','alias-thread','Alias proposal','Original approved proposal copy')").run();
    sales.prepare("INSERT INTO service_proposals VALUES('alias-message',1,?,'alias-lead',41)")
      .run(JSON.stringify({body:"Original approved proposal copy",commercialIdentity:{market:"AU",channel:"buyer-requests",
        offerVersion:"standard",controlCopyVersion:"proposal-default-v1",controlCopyTemplateHash:correctiveControlCopyTemplateHash,
        controlCopyHash:createHash("sha256").update("Original approved proposal copy").digest("hex")}}));
    sales.prepare("INSERT INTO communication_effects VALUES('b1','seller@example.invalid',?,'proposal:alias-message','sent',1050,?,?,?)")
      .run(alias,JSON.stringify({threadId:"alias-thread"}),
        JSON.stringify({businessId:"b1",seller:"seller@example.invalid",recipient:alias,subject:"Alias proposal",body:"Original approved proposal copy"}),
        JSON.stringify({introduction:{buyerId:"buyer-0",permissionRevision:1,permissionExpiresAt:1150,sellerBindingRevision:1}}));
    expect(verifyCorrectiveBaseline(baseline))
      .toMatchObject({verified:false,buyerIds:[],response:0});
    sales.prepare("DELETE FROM service_proposals WHERE messageId='alias-message'").run();
    operations.prepare("UPDATE acquisition_observations SET relevant=0 WHERE buyer='buyer-9'").run();
    operations.prepare("INSERT INTO acquisition_observations VALUES('b1','buyer-9','requests',1011,1)").run();
    expect(verifyCorrectiveBaseline(baseline))
      .toMatchObject({verified:false,buyerIds:[],response:0});
    expect(verifyCorrectiveBaseline({...baseline,now:1199}).verified).toBe(false);
    sales.prepare("DELETE FROM communication_effects WHERE slot='proposal:message-9'").run();
    expect(verifyCorrectiveBaseline(baseline).verified).toBe(false);
  }finally{operations.close();sales.close();}
});
function recordWithOptionalLegacyAttestation(input:Record<string,unknown>,recordedAt:number){
  const {complete,...source}=input;
  const summary=recordCorrectiveEvidence(source,recordedAt);
  return complete===true?attestCorrectiveEvidence({...source,complete:true},recordedAt+1):summary;
}
it("keeps the launch deadline and warns before day three when recorded capacity is insufficient",()=>{
  const launch=1_700_000_000_000;
  expect(decisionSchedule(launch,launch+12*hour)).toEqual(["access-6","access-12","daily-0"]);
  const result=evaluateDecision({launch,now:launch+72*hour,netCents:100000,refundCents:5000,
    reversedCents:0,bank:null,unknowns:["Settlement capacity unconfirmed"],backlog:2,
    credibleBuys:0,capacityCents:200000,days:[50000,50000],cohorts:[],
    access:[{businessId:"b1",sourceId:"source",state:"available",observedAt:launch}]});
  expect(result.deadline).toBe(launch+168*hour);
  expect(result.gapCents).toBe(900000);
  expect(result.warnings).toEqual(["Known settlement capacity cannot close the gap."]);
  expect(evaluateDecision({launch,now:launch+72*hour,netCents:0,refundCents:0,reversedCents:0,bank:null,
    unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,days:[],cohorts:[]}).warnings)
    .toContain("Serious risk. No payment or credible near-term buying evidence by day three.");
  expect(result.floor.unconditionalCents).toBe(0);
  expect(result.floor.observedDailyCents).toBe(50000);
});

it("projects every persisted corrective status to the Chief and owning Manager without Buyer identities",()=>{
  const home=mkdtempSync(join(tmpdir(),"decision-corrective-projection-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    operationStore(true,db=>db.exec("CREATE TABLE commercial_decisions(key TEXT PRIMARY KEY,at INTEGER NOT NULL,report TEXT NOT NULL)"));
    const statuses=["selected","held","failed","inconclusive"] as const;
    const report={at:123,deadline:456,pivots:[{businessId:"b1",trialId:41,action:{variable:"message"}}],experiments:
      statuses.map(status=>({businessId:"b1",test:"Review corrective experiment",corrective:{id:"c-"+status,
        businessId:"b1",trialId:41,status,baselineBuyerIds:["private-buyer-id"],actualCostCents:null,actualEffortMinutes:null}}))};
    operationStore(true,db=>db.prepare("INSERT INTO commercial_decisions VALUES(?,?,?)").run("projection",123,JSON.stringify(report)));
    const chief=readCommercialDecisions().latest as {experiments:Array<{corrective:{status:string}}>}|null;
    const manager=JSON.parse(managerCommercialDecisionContext("b1")) as {experiments:Array<{corrective:{status:string}}>}|null;
    expect(chief?.experiments.map(e=>e.corrective.status)).toEqual(statuses);
    expect(manager?.experiments.map(e=>e.corrective.status)).toEqual(statuses);
    expect(managerCommercialDecisionContext("b1")).not.toContain("private-buyer-id");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("counts a generic corrective reply only on the exact proposal thread",()=>{
  const db=new Database(":memory:");
  try{
    db.exec(`CREATE TABLE sales_replies(id TEXT,leadId TEXT,"from" TEXT,receivedAt INTEGER);
      CREATE TABLE sales_reply_lineage(replyId TEXT,account TEXT,threadId TEXT);`);
    db.prepare(`INSERT INTO sales_replies VALUES('reply-other','lead-1','buyer@example.invalid',110)` ).run();
    db.prepare(`INSERT INTO sales_reply_lineage VALUES('reply-other','seller@example.invalid','thread-other')`).run();
    const input={leadId:"lead-1",messageId:"proposal",email:"buyer@example.invalid",account:"seller@example.invalid",
      threadId:"thread-proposal",sentAt:100,endsAt:200,feedbackWindowMs:100,variable:"message"};
    expect(correctiveReplyOutcome(db,input)).toEqual({response:false,acceptedQuote:false});
    db.prepare(`INSERT INTO sales_replies VALUES('reply-match','lead-1','buyer@example.invalid',120)` ).run();
    db.prepare(`INSERT INTO sales_reply_lineage VALUES('reply-match','seller@example.invalid','thread-proposal')`).run();
    expect(correctiveReplyOutcome(db,input)).toEqual({response:true,acceptedQuote:false});
  }finally{db.close();}
});

it.each(["suppressed","review"] as const)("retains sent corrective exposure after the Buyer becomes %s and blocks a new proposal",status=>{
  const home=mkdtempSync(join(tmpdir(),"decision-corrective-history-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now(),email="historical-buyer@example.invalid",buyerId="buyer-historical";
  try{
    const correction=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"message",
      market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,
      attributableCostCents:500,baselineExposure:10,baselineResponse:1,
      baselineBuyerIds:[buyerId,...Array.from({length:9},(_,i)=>`baseline-${i}`)],actualCostCents:null,costCapCents:150,
      baselineStartedAt:now-6000,baselineEndsAt:now-4000,baselineWindowVerified:true,actualEffortMinutes:null,
      at:now-1000,feedbackWindowMs:2000});
    operationStore(true,operations=>{
      operations.exec(`CREATE TABLE portfolio_buyer_keys(key TEXT,buyer TEXT);
        CREATE TABLE portfolio_buyers(id TEXT,owner TEXT,review INTEGER,suppressed INTEGER);
        CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,enabled INTEGER);
        CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT,PRIMARY KEY(businessId,day));`);
      operations.exec("CREATE TABLE commercial_experiment_stops(businessId TEXT,day TEXT,reason TEXT,at INTEGER)");
      operations.prepare("INSERT INTO portfolio_buyers VALUES(?, 'b1', 0, 0)").run(buyerId);
      operations.prepare("INSERT INTO discovery_trial_bindings VALUES('b1',41,1)").run();
      operations.prepare("INSERT INTO portfolio_buyer_keys VALUES(?,?)")
        .run(createHash("sha256").update("email:"+email).digest("hex"),buyerId);
      operations.prepare("INSERT INTO commercial_experiments VALUES(?,?,?)")
        .run("b1",new Date(now).toISOString().slice(0,10),JSON.stringify({businessId:"b1",variable:"message",corrective:correction}));
    });
    withSales(sales=>{
      sales.exec(`CREATE TABLE IF NOT EXISTS service_proposals(messageId TEXT,revision INTEGER,leadId TEXT,experimentId INTEGER,terms TEXT);
        CREATE TABLE IF NOT EXISTS sales_reply_lineage(replyId TEXT,account TEXT,threadId TEXT);`);
      sales.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email) VALUES('lead-1','Buyer','fixture:buyer','{}',?,'qualified',?)")
        .run(now-1000,email);
      sales.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt,threadId,account) VALUES('message-1','lead-1','Proposal',?,'sent',?,?,?,'seller@example.invalid')")
        .run(correction.changedValue,now-500,now-500,"thread-1");
      sales.prepare("INSERT INTO service_proposals VALUES('message-1',1,'lead-1',41,?)")
        .run(JSON.stringify({commercialExperimentId:correction.id,experimentVariant:"message",body:correction.changedValue}));
      sales.prepare(`INSERT INTO sales_replies(id,leadId,"from",text,receivedAt) VALUES('reply-1','lead-1',?,'Interested',?)`).run(email,now-400);
      sales.prepare("INSERT INTO sales_reply_lineage VALUES('reply-1','seller@example.invalid','thread-1')").run();
    });

    expect(commercialDraftExperiment(41,email,{market:"AU",channel:"buyer-requests",offerVersion:"standard"},now))
      .toMatchObject({state:"selected",id:correction.id});
    const before=operationStore(false,operations=>correctiveObservations(operations,correction,now));
    expect(before).toEqual([expect.objectContaining({buyerId,sent:true,response:true,value:correction.changedValue})]);
    operationStore(true,operations=>operations.prepare(`UPDATE portfolio_buyers SET ${status}=? WHERE id=?`).run(1,buyerId));
    const after=operationStore(false,operations=>correctiveObservations(operations,correction,now));
    expect(after).toEqual(before);
    expect(assessCorrectiveExperiment(correction,now,after)).toMatchObject({actualExposures:1,actualVariableChanged:true});
    expect(commercialDraftExperiment(41,email,{market:"AU",channel:"buyer-requests",offerVersion:"standard"},now))
      .toEqual({state:"held"});
  }finally{
    vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});

it("gives a send at the end of exposure its full feedback window",()=>{
  const db=new Database(":memory:");
  try{
    db.exec(`CREATE TABLE sales_replies(id TEXT,leadId TEXT,"from" TEXT,receivedAt INTEGER);
      CREATE TABLE sales_reply_lineage(replyId TEXT,account TEXT,threadId TEXT);`);
    const input={leadId:"lead-1",messageId:"proposal",email:"buyer@example.invalid",account:"seller@example.invalid",
      threadId:"thread-proposal",sentAt:200,endsAt:200,feedbackWindowMs:100,variable:"message"};
    db.prepare(`INSERT INTO sales_replies VALUES('reply-in-window','lead-1','buyer@example.invalid',250)` ).run();
    db.prepare(`INSERT INTO sales_reply_lineage VALUES('reply-in-window','seller@example.invalid','thread-proposal')`).run();
    expect(correctiveReplyOutcome(db,input)).toEqual({response:true,acceptedQuote:false});
    expect(correctiveReplyOutcome(db,{...input,now:225})).toEqual({response:false,acceptedQuote:false});
    db.prepare(`INSERT INTO sales_replies VALUES('reply-after-window','lead-2','buyer@example.invalid',301)` ).run();
    db.prepare(`INSERT INTO sales_reply_lineage VALUES('reply-after-window','seller@example.invalid','thread-proposal')`).run();
    expect(correctiveReplyOutcome(db,{...input,leadId:"lead-2"})).toEqual({response:false,acceptedQuote:false});
  }finally{db.close();}
});

it("records correction cost and effort only for the exact frozen trial, source and window",()=>{
  const home=mkdtempSync(join(tmpdir(),"decision-corrective-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const correction=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"message",
      market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
      baselineExposure:10,baselineResponse:1,baselineBuyerIds:Array.from({length:10},(_,i)=>"buyer-"+i),
      actualCostCents:null,costCapCents:150,baselineStartedAt:700,baselineEndsAt:800,baselineWindowVerified:true,
      actualEffortMinutes:null,at:1000,feedbackWindowMs:100});
    operationStore(true,db=>{
      db.exec("CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT,PRIMARY KEY(businessId,day))");
      db.prepare("INSERT INTO commercial_experiments VALUES(?,?,?)").run("b1","2026-12-31",JSON.stringify({businessId:"b1",corrective:correction}));
    });
    const cost={businessId:"b1",trialId:41,correctionId:correction.id,kind:"cost" as const,sourceId:"fixture-invoice-1",
      occurredAt:1050,amountMinor:151,currency:"AUD",evidence:"Owner checked the dated source invoice.",complete:true};
    expect(recordWithOptionalLegacyAttestation(cost,1100)).toMatchObject({costCents:151,costComplete:true});
    expect(recordWithOptionalLegacyAttestation(cost,1150)).toMatchObject({costCents:151,costComplete:true});
    expect(()=>recordWithOptionalLegacyAttestation({...cost,amountMinor:152},1150)).toThrow("different evidence");
    expect(()=>recordWithOptionalLegacyAttestation({...cost,trialId:42,sourceId:"fixture-wrong-trial"},1150))
      .toThrow("exact selected correction");
    expect(()=>recordWithOptionalLegacyAttestation({...cost,sourceId:"fixture-outside-window",occurredAt:1201},1250))
      .toThrow("frozen correction window");
    expect(recordWithOptionalLegacyAttestation({...cost,sourceId:"fixture-unfinished-cost",amountMinor:0,complete:false},1150))
      .toMatchObject({costCents:null,costComplete:false});
    expect(recordWithOptionalLegacyAttestation({...cost,sourceId:"fixture-cost-completeness",amountMinor:0,complete:true},1150))
      .toMatchObject({costCents:151,costComplete:true});
    const effort={businessId:"b1",trialId:41,correctionId:correction.id,kind:"effort" as const,sourceId:"fixture-owner-work-1",
      occurredAt:1060,minutes:17,evidence:"Owner reviewed the saved preparation notes.",complete:true};
    expect(recordWithOptionalLegacyAttestation(effort,1150)).toMatchObject({effortMinutes:17,effortComplete:true});
    expect(readCorrectiveEvidence({businessId:"b1",trialId:41,correctionId:correction.id}))
      .toMatchObject({costCents:151,effortMinutes:17,costComplete:true,effortComplete:true});
    operationStore(true,db=>db.prepare("INSERT INTO commercial_decisions VALUES(?,?,?)")
      .run("fixture-report",1150,JSON.stringify({at:1150,experiments:[{businessId:"b1",corrective:correction}]})));
    const projected=readCommercialDecisions().latest as {experiments:Array<{corrective:{actualCostCents:number|null;actualEffortMinutes:number|null;baselineBuyerIds?:string[]}}>}|null;
    expect(projected?.experiments[0].corrective).toMatchObject({actualCostCents:151,actualEffortMinutes:17});
    expect(projected?.experiments[0].corrective).not.toHaveProperty("baselineBuyerIds");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("keeps completed non-AUD costs unknown when the correction has no frozen conversion",()=>{
  const home=mkdtempSync(join(tmpdir(),"decision-corrective-unconverted-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const correction=selectCorrectiveExperiment({businessId:"b1",trialId:42,source:"requests",variable:"message",
      market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:0,timeLimitMinutes:60,attributableCostCents:0,
      baselineExposure:10,baselineResponse:1,baselineBuyerIds:Array.from({length:10},(_,i)=>"buyer-"+i),
      actualCostCents:null,costCapCents:0,baselineStartedAt:700,baselineEndsAt:800,baselineWindowVerified:true,
      actualEffortMinutes:null,at:1000,feedbackWindowMs:100});
    operationStore(true,db=>{
      db.exec("CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT,PRIMARY KEY(businessId,day))");
      db.prepare("INSERT INTO commercial_experiments VALUES(?,?,?)").run("b1","2026-12-31",JSON.stringify({businessId:"b1",corrective:correction}));
    });
    expect(recordWithOptionalLegacyAttestation({businessId:"b1",trialId:42,correctionId:correction.id,kind:"cost",
      sourceId:"fixture-cad-invoice",occurredAt:1050,amountMinor:100,currency:"CAD",
      evidence:"Owner checked foreign currency invoice; no frozen CAD rate exists.",complete:true},1100))
      .toMatchObject({costComplete:true,costCents:null});
    const summary=recordWithOptionalLegacyAttestation({businessId:"b1",trialId:42,correctionId:correction.id,kind:"effort",
      sourceId:"fixture-cad-effort",occurredAt:1050,minutes:0,evidence:"Owner confirmed no time was spent.",complete:true},1100);
    const latest=assessCorrectiveExperiment({...correction,actualCostCents:summary.costCents,actualEffortMinutes:summary.effortMinutes,
      costEvidenceComplete:summary.costComplete,effortEvidenceComplete:summary.effortComplete},1200,[]);
    expect(latest.status).toBe("inconclusive");
    expect(correctiveReviewRemainsCurrent(correction,1200,latest)).toBe(false);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("keeps scoped cost and effort evidence while the baseline is still unverified",()=>{
  const home=mkdtempSync(join(tmpdir(),"decision-corrective-baseline-pending-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const correction=selectCorrectiveExperiment({businessId:"b1",trialId:43,source:"requests",variable:"message",
      market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
      baselineExposure:10,baselineResponse:1,baselineBuyerIds:Array.from({length:10},(_,i)=>"buyer-"+i),
      actualCostCents:null,costCapCents:150,baselineStartedAt:700,baselineEndsAt:800,baselineWindowVerified:false,
      actualEffortMinutes:null,at:1000,feedbackWindowMs:100});
    expect(correction.status).toBe("inconclusive");
    operationStore(true,db=>{
      db.exec("CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT,PRIMARY KEY(businessId,day))");
      db.prepare("INSERT INTO commercial_experiments VALUES(?,?,?)").run("b1","2026-12-31",JSON.stringify({businessId:"b1",corrective:correction}));
    });
    const cost={businessId:"b1",trialId:43,correctionId:correction.id,kind:"cost" as const,
      sourceId:"fixture-pending-baseline-cost",occurredAt:1050,amountMinor:40,currency:"AUD",
      evidence:"Owner checked the correction cost source."};
    expect(recordCorrectiveEvidence(cost,1100))
      .toMatchObject({costCents:null,costComplete:false});
    expect(attestCorrectiveEvidence({...cost,complete:true},1101))
      .toMatchObject({costCents:40,costComplete:true});
    expect(recordCorrectiveEvidence(cost,1102))
      .toMatchObject({costCents:40,costComplete:true});
    const added={...cost,sourceId:"fixture-pending-baseline-cost-2",amountMinor:5};
    expect(recordCorrectiveEvidence(added,1103))
      .toMatchObject({costCents:null,costComplete:false});
    expect(attestCorrectiveEvidence({...cost,complete:true},1104))
      .toMatchObject({costCents:45,costComplete:true});
    const saved=readCorrectiveEvidence({businessId:"b1",trialId:43,correctionId:correction.id});
    const observations=Array.from({length:10},(_,i)=>({buyerId:"buyer-"+i,at:1001+i,variable:"message",
      value:correction.changedValue!,sent:true,response:true,acceptedQuote:false}));
    expect(assessCorrectiveExperiment({...correction,actualCostCents:saved.costCents,actualEffortMinutes:0},1200,observations).status)
      .toBe("inconclusive");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("converts USD correction costs only with the frozen FX evidence and rounds against the cap",()=>{
  const home=mkdtempSync(join(tmpdir(),"decision-corrective-fx-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const correction=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"message",
      market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
      baselineExposure:10,baselineResponse:1,baselineBuyerIds:Array.from({length:10},(_,i)=>"buyer-"+i),
      actualCostCents:null,costCapCents:150,baselineStartedAt:700,baselineEndsAt:800,baselineWindowVerified:true,
      actualEffortMinutes:null,at:1000,feedbackWindowMs:100,usdRateCents:150,fxEvidence:"Frozen USD 1 to AUD 1.50"});
    operationStore(true,db=>{
      db.exec("CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT,PRIMARY KEY(businessId,day))");
      db.prepare("INSERT INTO commercial_experiments VALUES(?,?,?)").run("b1","2026-12-31",JSON.stringify({businessId:"b1",corrective:correction}));
    });
    const cost={businessId:"b1",trialId:41,correctionId:correction.id,kind:"cost" as const,sourceId:"fixture-usd-invoice",
      occurredAt:1050,amountMinor:101,currency:"USD",evidence:"Owner checked USD source invoice against frozen FX evidence.",complete:true};
    expect(recordWithOptionalLegacyAttestation(cost,1100)).toMatchObject({costCents:152,costComplete:true});
    const observations=Array.from({length:10},(_,i)=>({buyerId:"buyer-"+i,at:1001+i,variable:"message",
      value:correction.changedValue!,sent:true,response:i<2,acceptedQuote:false}));
    const evidence=readCorrectiveEvidence({businessId:"b1",trialId:41,correctionId:correction.id});
    expect(assessCorrectiveExperiment({...correction,actualCostCents:evidence.costCents,actualEffortMinutes:30},1200,observations))
      .toMatchObject({status:"failed",result:expect.stringContaining("cost cap")});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("simulates days four to seven, a missed deadline and recovery without resetting launch",()=>{
  const launch=1_700_000_000_000;
  const base={launch,netCents:0,refundCents:0,reversedCents:0,bank:null,unknowns:[],
    backlog:2,credibleBuys:0,capacityCents:null,days:[],cohorts:[]};
  for(const day of [4,5,6,7]){
    const report=evaluateDecision({...base,now:launch+day*24*hour});
    expect(report.deadline).toBe(launch+7*24*hour);
    expect(report.gapCents).toBe(1_000_000);
    expect(report.backlog).toBe(2);
  }
  const recovery=evaluateDecision({...base,now:launch+8*24*hour,netCents:200000});
  expect(recovery.missed).toEqual([{deadline:launch+7*24*hour,targetCents:1_000_000,gapCents:800000}]);
  expect(recovery.nextDeadline).toBe(launch+30*24*hour);
  expect(recovery.floor.unconditionalCents).toBe(0);
});

import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {vi} from "vitest";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance} from "../manual-finance.js";
import {decideOperation,operationStore} from "../commerce/commercial-mandate.js";
import {readCommercialDecisions,runCommercialDecisions,preferredDiscoverySource,managerCommercialDecisionContext} from "../commerce/commercial-decisions.js";
import {commercialTick} from "../dashboard/commercial-operation.js";
import {createDashboardServer} from "../dashboard/server.js";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));
it("records timed reviews through the commercial scheduler and serves the dated report locally",async()=>{
  const home=mkdtempSync(join(tmpdir(),"decisions-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const server=createDashboardServer();
  try{
    const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"}));
    withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
    const now=Date.now(),launch=now-72*hour;
    decideOperation(true,0,true,launch);
    operationStore(true,db=>{
      db.exec("CREATE TABLE IF NOT EXISTS commercial_launch(id INTEGER PRIMARY KEY,at INTEGER,revision INTEGER)");
      db.prepare("INSERT OR IGNORE INTO commercial_launch VALUES(1,?,1)").run(launch);
    });
    await commercialTick(now);
    const report=readCommercialDecisions();
    expect(report.latest.at).toBe(now);
    expect(report.latest.warnings).toContain("Serious risk. No payment or credible near-term buying evidence by day three.");
    expect(report.history.some(r=>r.key.endsWith(":allocation-72"))).toBe(true);
    const checkpoints=report.history.filter(r=>r.key.includes(":access-") ||
      r.key.includes(":exposure-") || r.key.includes(":results-") || r.key.includes(":allocation-"));
    expect(checkpoints.map(r=>[r.checkpoint,r.focus,r.scheduledAt,r.at]).reverse()).toEqual([
      ["access-6","access at 6 hours",launch+6*hour,now],
      ["access-12","access at 12 hours",launch+12*hour,now],
      ["exposure-24","exposure",launch+24*hour,now],
      ["results-48","results and costs",launch+48*hour,now],
      ["allocation-72","allocation",launch+72*hour,now]
    ]);
    operationStore(true,db=>{
      db.exec(`INSERT INTO ventures(key,id,managerId,name,brief,startedAt,state,exposure,priority,evidence,reason,generation,eligible)
        VALUES('k1','b1','m1','One','Brief',1,'active',0,0,'','',1,1),('k2','b2','m2','Two','Brief',1,'active',0,0,'','',1,1);
        INSERT INTO customer_finders(businessId,id,managerId,generation) VALUES('b1','f1','m1',1),('b2','f2','m2',1);
        INSERT INTO portfolio_buyers(id,review,suppressed,owner) VALUES('buyer1',0,0,'b1'),('buyer2',0,0,'b2');`);
      const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
      for(const [business,buyer,email] of [["b1","buyer1","one@example.org"],["b2","buyer2","two@example.org"]]){
        const p={identity:email,source:"request",observedAt:now-1000,fit:"Fit",need:"CSV",contact:"allowed",
          sourceKind:"request",offerId:"csv-cleanup",fitEvidence:"supported"};
        db.prepare("INSERT INTO acquisition_observations(event,business,buyer,sourceId,at,disposition,relevant) VALUES(?,?,?,?,?,'qualified',1)")
          .run(hash(JSON.stringify([business,buyer,p.source,p.observedAt,null])),business,buyer,"public-buying-requests",now-1000);
        db.prepare("INSERT INTO portfolio_buyer_keys VALUES(?,?)").run(hash("email:"+email),buyer);
        db.prepare("INSERT INTO finder_qualification_sources VALUES(?,?,?,?,?)").run(business,buyer,"request",now-1000,JSON.stringify(p));
        db.prepare("INSERT INTO finder_handoff_events VALUES(?,?,?,?,?,?)").run(business,buyer,"request",now-1000,business==="b1"?"f1":"f2",JSON.stringify(p));
      }
    });
    operationStore(true,db=>{
      db.exec("CREATE TABLE IF NOT EXISTS discovery_attempts(id TEXT PRIMARY KEY,businessId TEXT NOT NULL,sourceId TEXT NOT NULL,scopeKey TEXT NOT NULL,day TEXT NOT NULL,reserved INTEGER NOT NULL,cost INTEGER,state TEXT NOT NULL,createdAt INTEGER NOT NULL,scope TEXT NOT NULL,cursor TEXT,resultCursor TEXT,observations INTEGER)");
      db.prepare("INSERT INTO discovery_attempts(id,businessId,sourceId,scopeKey,day,reserved,cost,state,createdAt,scope) VALUES('fixture','b1','public-buying-requests','v1','2026-01-01',1234,1234,'complete',?,'{}')").run(now-500);
    });
    const decisions=runCommercialDecisions(now);
    expect(decisions?.experiments.find(e=>e.businessId==="b1")).toMatchObject({costCents:1234,costCurrency:"AUD"});
    expect(JSON.parse(managerCommercialDecisionContext("b1"))).toMatchObject({authorizesSpending:false,
      experiments:[expect.objectContaining({businessId:"b1",costCurrency:"AUD"})]});
    expect(JSON.parse(managerCommercialDecisionContext("b1"))).not.toHaveProperty("warnings");
    expect(managerCommercialDecisionContext("unknown")).toBe("");
    expect(preferredDiscoverySource("b1",now,["public-buying-requests","licensed-directory"])).toBe("licensed-directory");
    expect(preferredDiscoverySource("b1",now,["public-buying-requests","owner-public-signals"])).toBeNull();
    expect(preferredDiscoverySource("b2",now,["public-buying-requests"])).toBeNull();
    const count=report.history.length;
    runCommercialDecisions(now);
    expect(readCommercialDecisions().history.length).toBeGreaterThan(count);
    const persistedCount=readCommercialDecisions().history.length;
    runCommercialDecisions(now);
    expect(readCommercialDecisions().history).toHaveLength(persistedCount);
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address || typeof address==="string")throw Error("No local server");
    const response=await fetch("http://127.0.0.1:"+address.port+"/api/commercial-operation/decisions");
    expect(response.status).toBe(200);
    expect((await response.json()).latest.deadline).toBe(launch+7*24*hour);
    if(process.env.MAKO_TEST_BROWSER){
      const {chromium,webkit}=await import("playwright");
      for(const engine of [chromium,webkit]){
      const browser=await engine.launch({headless:true});
      try{
        for(const theme of ["dark","light"]){
          const page=await browser.newPage({viewport:{width:theme==="dark"?375:1440,height:900}});
          await page.route("**/*",r=>new URL(r.request().url()).hostname==="127.0.0.1"?r.continue():r.abort());
          await page.goto("http://127.0.0.1:"+address.port+"/settings?theme="+theme+"#commercial");
          await page.getByText("Chief decision reports",{exact:true}).click();
          await page.getByText("Warning · Serious risk. No payment or credible near-term buying evidence by day three.",{exact:true}).waitFor();
          expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
          await page.close();
        }
      }finally{await browser.close();}
      }
    }
    const first=decisions?.experiments.find(e=>e.businessId==="b1");
    expect(first).toMatchObject({businessId:"b1",day:new Date(now).toISOString().slice(0,10),
      variable:expect.any(String),baseline:expect.any(Object),test:expect.any(String),stop:expect.stringContaining("Stop")});
    const replay=runCommercialDecisions(now+1);
    expect(replay?.experiments.find(e=>e.businessId==="b1")).toEqual(first);
    const next=runCommercialDecisions(now+24*hour);
    expect(next?.experiments.find(e=>e.businessId==="b1")?.outcome).toMatchObject({
      from:first?.day,previousVariable:first?.variable,before:first?.baseline
    });
    operationStore(true,db=>db.prepare("INSERT INTO commercial_decisions VALUES(?,?,?)").run("peer-scope-fixture",now+2,
      JSON.stringify({at:now+2,deadline:now+3,warnings:["B2-only private constraint"],
        pivots:[{businessId:"b1",action:"own evidence"},{businessId:"b2",action:"peer evidence"}],
        experiments:[{businessId:"b1",test:"own test",corrective:{id:"c1",baselineBuyerIds:["private-buyer-id"]}},
          {businessId:"b2",test:"peer test"}]})));
    const ownDecision=managerCommercialDecisionContext("b1");
    expect(ownDecision).toContain("own evidence");
    expect(ownDecision).not.toContain("B2-only private constraint");
    expect(ownDecision).not.toContain("peer evidence");
    expect(ownDecision).not.toContain("peer test");
    expect(ownDecision).not.toContain("private-buyer-id");
    decideOperation(false,1,true);
    expect(runCommercialDecisions(now+hour)).toBeNull();
  }finally{
    server.closeAllConnections();
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
},30000);

it("warns at both access checkpoints when access is revoked or unverified",()=>{
  const launch=1_700_000_000_000;
  const base={launch,netCents:0,refundCents:0,reversedCents:0,bank:null,unknowns:[],
    backlog:0,credibleBuys:0,capacityCents:null,days:[],cohorts:[]};
  for(const hours of [6,12]){
    for(const state of ["revoked","unknown","unavailable"] as const){
      const result=evaluateDecision({...base,now:launch+hours*hour,access:[{businessId:"b",sourceId:"s",state,observedAt:launch}]});
      expect(result.warnings.some(w=>w.includes("Acquisition access"))).toBe(true);
    }
  }
});

import {readDiscoveryAccess,type DiscoverySource} from "../commerce/discovery-scheduler.js";

it("requires a recent completed read under the current source permission",()=>{
  const home=mkdtempSync(join(tmpdir(),"access-proof-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  const scope={key:"v1",permission:"Owner approved",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000};
  const source:DiscoverySource={id:"source",kind:"requests",inventory:()=>scope,
    read:async()=>{throw Error("No live reads");}};
  try{
    operationStore(true,db=>{
      db.exec("CREATE TABLE discovery_attempts(businessId TEXT,sourceId TEXT,scopeKey TEXT,state TEXT,createdAt INTEGER)");
      db.prepare("INSERT INTO discovery_attempts VALUES('b','source','v1','complete',?)").run(now-1000);
    });
    expect(readDiscoveryAccess("b","source",now,[source]).state).toBe("available");
    expect(readDiscoveryAccess("other","source",now,[source]).state).toBe("unknown");
    expect(readDiscoveryAccess("b","source",now+12*hour,[source]).state).toBe("unknown");
    scope.key="v2";
    expect(readDiscoveryAccess("b","source",now,[source]).state).toBe("revoked");
    scope.key="v1";
    operationStore(true,db=>db.prepare("INSERT INTO discovery_attempts VALUES('b','source','v1','failed',?)").run(now));
    expect(readDiscoveryAccess("b","source",now,[source]).state).toBe("unavailable");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("checks every distinct source even when another source for the Business is healthy",()=>{
  const sources=[{businessId:"b",source:"healthy"},{businessId:"b",source:"revoked"},
    {businessId:"b",source:"healthy"}];
  const access=commercialAccessForCohorts(sources,(businessId,sourceId)=>({
    businessId,sourceId,state:sourceId==="healthy"?"available":"revoked",observedAt:1_700_000_000_000
  }));
  expect(access.map(a=>[a.sourceId,a.state])).toEqual([["healthy","available"],["revoked","revoked"]]);
  const launch=1_700_000_000_000;
  for(const hours of [6,12]){
    const result=evaluateDecision({launch,now:launch+hours*hour,netCents:0,refundCents:0,
      reversedCents:0,bank:null,unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,
      days:[],cohorts:[],access});
    expect(result.warnings.some(w=>w.includes("Acquisition access"))).toBe(true);
  }
});

it("projects the intended focus of an older late review without rewriting its history",()=>{
  const home=mkdtempSync(join(tmpdir(),"legacy-checkpoint-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const launch=1_700_000_000_000,observed=launch+72*hour;
  try{
    operationStore(true,db=>{
      db.exec("CREATE TABLE commercial_decisions(key TEXT PRIMARY KEY,at INTEGER NOT NULL,report TEXT NOT NULL)");
      db.prepare("INSERT INTO commercial_decisions VALUES(?,?,?)").run(launch+":access-6",observed,
        JSON.stringify({at:observed,focus:"allocation",scheduledAt:launch+6*hour,warnings:[]}));
    });
    const report=readCommercialDecisions();
    expect(report.latest).toMatchObject({checkpoint:"access-6",focus:"access at 6 hours",at:observed,
      scheduledAt:launch+6*hour});
    expect(report.history[0]).toMatchObject({checkpoint:"access-6",focus:"access at 6 hours",at:observed});
    operationStore(false,db=>{
      const row=db.prepare("SELECT report FROM commercial_decisions").get() as {report:string};
      expect(JSON.parse(row.report).focus).toBe("allocation");
    });
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

import {calculateCommercialFeasibility} from "../commerce/commercial-feasibility.js";
it("uses the exact trial and source scenario for a corrective decision in either cohort order",()=>{
  const now=1_700_000_000_000;
  const evidence=<T>(value:T)=>({value,source:"register",observedAt:now});
  const scenario=calculateCommercialFeasibility({now,deadline:now+86400000,targetCents:1000000,
    settledCents:0,priceUsdCents:evidence(250000),reachableBuyers:evidence(20),
    conversion:evidence({exposed:10,paid:2}),deliverySlots:evidence(3),settlementDelayMs:evidence(1000)});
  const current={businessId:"b",trialId:2,source:"same",stages:[],
    bottleneck:{stage:"engagement",reason:"No replies",nextTest:"Observe replies"},
    costs:{currency:"AUD" as const,attributableCents:null}};
  const prior={...current,trialId:null};
  const scoped={businessId:"b",trialId:2,source:"same",scenario};
  const feasibility={availability:"available",cohorts:[scoped]} as unknown as NonNullable<Parameters<typeof evaluateDecision>[0]["feasibility"]>;
  for(const cohorts of [[prior,current],[current,prior]]){
    const result=evaluateDecision({launch:now-3600000,now,netCents:0,refundCents:0,reversedCents:0,
      bank:null,unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,days:[],cohorts,feasibility});
    expect(result.pivots.find(p=>p.trialId===null)?.feasibility).toBeNull();
    expect(result.pivots.find(p=>p.trialId===2)?.action).toMatchObject({
      variable:"delivery",test:"Verify delivery slots against existing commitments for one supported order."});
  }
  for(const stage of ["payment","delivery","refunds"]){
    const result=evaluateDecision({launch:now-3600000,now,netCents:0,refundCents:0,reversedCents:0,
      bank:null,unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,days:[],
      cohorts:[{...current,bottleneck:{...current.bottleneck,stage}}],feasibility});
    expect(result.pivots[0].action.variable).toBe(stage==="payment"?"payment":stage==="delivery"?"pause offer":"refund investigation");
  }
});

it("keeps refund investigation ahead of delivery and feasibility when refunds are recorded",()=>{
  const now=1_700_000_000_000;
  const scenario=calculateCommercialFeasibility({now,deadline:now+86400000,targetCents:1000000,
    settledCents:0,priceUsdCents:null,reachableBuyers:null,conversion:null,deliverySlots:null,settlementDelayMs:null});
  const feasibility={availability:"available",cohorts:[{businessId:"b",trialId:1,source:"s",
    scenario:{...scenario,shortfallCents:100,limitingFactor:"reach",nextTest:"Grow reach"}}]} as unknown as NonNullable<Parameters<typeof evaluateDecision>[0]["feasibility"]>;
  const cohort={businessId:"b",trialId:1,source:"s",stages:[{name:"refunds" as const,count:1}],
    bottleneck:{stage:"delivery",reason:"Missing delivery",nextTest:"Review delivery"},
    costs:{currency:"AUD" as const,attributableCents:null}};
  const result=evaluateDecision({launch:now-3600000,now,netCents:0,refundCents:100,reversedCents:0,
    bank:null,unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,days:[],cohorts:[cohort],feasibility});
  expect(result.pivots[0].action).toMatchObject({variable:"refund investigation"});
});

it("selects outstanding obligations ahead of later funnel stages for the same Business",()=>{
  const cohort=(source:string,stage:string)=>({businessId:"b",trialId:1,source,
    stages:[],bottleneck:{stage,reason:"Recorded",nextTest:"Review"},
    costs:{currency:"AUD" as const,attributableCents:null}});
  for(const obligation of ["delivery","payment"]){
    const due=cohort("obligation",obligation);
    for(const later of ["repeat","profitability"]){
      const healthy=cohort("healthy",later);
      for(const order of [[due,healthy],[healthy,due]])
        expect(chooseCohorts(order).map(c=>c.source)).toEqual(["obligation"]);
    }
  }
  const refund={...cohort("refund","profitability"),stages:[{name:"refunds" as const,count:1}]};
  const delivery=cohort("delivery","delivery");
  for(const order of [[refund,delivery],[delivery,refund]])
    expect(chooseCohorts(order).map(c=>c.source)).toEqual(["refund"]);
});

import {reconcileVentures} from "../commerce/ventures.js";
import {reconcileCustomerFinders} from "../commerce/customer-finder.js";
import {withFinanceDatabase} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {bindRecordedRequests,unbindRecordedRequests} from "../commerce/discovery-recorded-requests.js";
import * as growthService from "../commerce/growth-service.js";

it("keeps a same-day experiment stopped after scoped permission is withdrawn and restored",async()=>{
  const home=mkdtempSync(join(tmpdir(),"decision-permission-stop-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const activeWorker=vi.spyOn(growthService,"growthWorkerActive").mockReturnValue(true);
  try{
    const chief=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review",openRouterKey:"fixture"});
    const chiefFile=join(chief,"agent.json");
    writeFileSync(chiefFile,JSON.stringify({...JSON.parse(readFileSync(chiefFile,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(chief,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"}));
    withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
    for(const [i,id] of ["mira","sol"].entries()){
      const assignment={method:i+1,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
      const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:"approved-"+id});
      const file=join(dir,"agent.json");
      writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
      withFinanceDatabase(db=>{
        db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
          CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
        const job="approved-"+id;
        const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:job,fingerprint:"abc",lessonIds:[],method:i+1,plan:1}};
        db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(job,id,JSON.stringify(request),JSON.stringify(assignment),id,i+1);
        db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(job,id,id);
      });
    }
    const now=Date.now();
    decideOperation(true,0,true,now-hour);
    operationStore(true,db=>{
      db.exec("CREATE TABLE IF NOT EXISTS commercial_launch(id INTEGER PRIMARY KEY,at INTEGER,revision INTEGER)");
      db.prepare("INSERT INTO commercial_launch VALUES(1,?,1)").run(now-hour);
    });
    reconcileVentures(["mira","sol"].map((managerId,i)=>({key:"method-"+(i+1)+"-plan-1-v1",name:managerId,brief:"Offer",managerId,startedAt:now-1000,
      exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"})),now);
    const [first,second]=reconcileCustomerFinders();
    expect([first.status,second.status]).toEqual(["active","active"]);
    selectServices(["csv-cleanup","sitemap"],0,catalogueRevision,true);
    withSales(db=>{
      demandStore(db);
      const add=db.prepare("INSERT INTO demand_experiments(hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic) VALUES('test','AU','buyer-requests',?,60,?,1)");
      add.run(now-1000,"csv-cleanup");add.run(now-1000,"sitemap");
    });
    bindRecordedRequests(first.businessId,1,true);
    bindRecordedRequests(second.businessId,2,true);
    operationStore(true,db=>{
      for(const [i,f] of [first,second].entries()){
        const buyer="buyer"+i,email="buyer"+i+"@example.org";
        const p={identity:email,source:"request"+i,observedAt:now-1000,fit:"Fit",need:"CSV",contact:"allowed",
          sourceKind:"request",offerId:"csv-cleanup",fitEvidence:"supported"};
        db.prepare("INSERT INTO portfolio_buyers(id,review,suppressed,owner) VALUES(?,0,0,?)").run(buyer,f.businessId);
        db.prepare("INSERT INTO acquisition_observations(event,business,buyer,sourceId,at,disposition,relevant) VALUES(?,?,?,?,?,'qualified',1)")
          .run(createHash("sha256").update(JSON.stringify([f.businessId,buyer,p.source,p.observedAt,null])).digest("hex"),
            f.businessId,buyer,i===0?"recorded-requests":"public-buying-requests",now-1000);
        db.prepare("INSERT INTO portfolio_buyer_keys VALUES(?,?)").run(createHash("sha256").update("email:"+email).digest("hex"),buyer);
        db.prepare("INSERT INTO finder_qualification_sources VALUES(?,?,?,?,?)").run(f.businessId,buyer,p.source,now-1000,JSON.stringify(p));
        db.prepare("INSERT INTO finder_handoff_events VALUES(?,?,?,?,?,?)").run(f.businessId,buyer,p.source,now-1000,f.id,JSON.stringify(p));
      }
      db.exec("CREATE TABLE IF NOT EXISTS discovery_attempts(id TEXT PRIMARY KEY,businessId TEXT NOT NULL,sourceId TEXT NOT NULL,scopeKey TEXT NOT NULL,day TEXT NOT NULL,reserved INTEGER NOT NULL,cost INTEGER,state TEXT NOT NULL,createdAt INTEGER NOT NULL,scope TEXT NOT NULL,cursor TEXT,resultCursor TEXT,observations INTEGER)");
      for(const [i,f] of [first,second].entries())db.prepare(
        "INSERT INTO discovery_attempts(id,businessId,sourceId,scopeKey,day,reserved,cost,state,createdAt,scope) VALUES(?,?,'recorded-requests',?,'fixture',0,0,'complete',?,'{}')")
        .run("attempt"+i,f.businessId,JSON.stringify([i+1,i===0?"csv-cleanup":"sitemap",1]),now-500);
    });
    const initial=runCommercialDecisions(now);
    expect(initial?.experiments.find(e=>e.businessId===second.businessId)?.variable).toBe("channel");
    expect(preferredDiscoverySource(second.businessId,now,["public-buying-requests","recorded-requests"])).toBe("recorded-requests");
    const stops=()=>operationStore(false,db=>db.prepare("SELECT businessId,reason FROM commercial_experiment_stops ORDER BY businessId").all());
    // Inventory revisions can change the scope key without withdrawing
    // permission. A mismatch with the previous read does not establish a stop.
    operationStore(true,db=>db.prepare("UPDATE discovery_attempts SET scopeKey='older-scope' WHERE id='attempt0'").run());
    runCommercialDecisions(now);
    expect(stops()).toEqual([]);
    operationStore(true,db=>db.prepare("UPDATE discovery_attempts SET scopeKey=? WHERE id='attempt0'")
      .run(JSON.stringify([1,"csv-cleanup",1])));
    // A failed read under the same permission is inconclusive.
    operationStore(true,db=>db.prepare("UPDATE discovery_attempts SET state='failed' WHERE id='attempt0'").run());
    runCommercialDecisions(now+1);
    expect(stops()).toEqual([]);
    operationStore(true,db=>db.prepare("UPDATE discovery_attempts SET state='complete' WHERE id='attempt0'").run());
    unbindRecordedRequests(first.businessId,true);
    runCommercialDecisions(now+2);
    expect(stops()).toEqual([{businessId:first.businessId,reason:"Source permission was withdrawn or revised."}]);
    expect(preferredDiscoverySource(second.businessId,now+2,["public-buying-requests","recorded-requests"])).toBe("recorded-requests");
    bindRecordedRequests(first.businessId,1,true);
    runCommercialDecisions(now+3);
    expect(stops()).toHaveLength(1);
    unbindRecordedRequests(second.businessId,true);
    runCommercialDecisions(now+4);
    bindRecordedRequests(second.businessId,2,true);
    runCommercialDecisions(now+5);
    expect(stops()).toHaveLength(2);
    expect(preferredDiscoverySource(second.businessId,now+5,["public-buying-requests","recorded-requests"])).toBeNull();
    expect(runCommercialDecisions(now+6)?.experiments).toEqual(initial?.experiments);
    // A withdrawn original source also stops a newly admitted daily experiment.
    unbindRecordedRequests(first.businessId,true);
    runCommercialDecisions(now+86400000);
    expect(operationStore(false,db=>db.prepare(
      "SELECT 1 FROM commercial_experiment_stops WHERE businessId=? AND day=?")
      .get(first.businessId,new Date(now+86400000).toISOString().slice(0,10)))).toBeTruthy();
  }finally{activeWorker.mockRestore();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);
