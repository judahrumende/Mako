import {afterEach,expect,it,vi} from "vitest";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {defaultSalesDraft,recordSalesReply,salesLead} from "../sales.js";
import {salesService} from "../dashboard/sales-service.js";
import {decideOperation} from "../commerce/commercial-mandate.js";
import {reconcileVentures} from "../commerce/ventures.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {copySchema} from "../commerce/business-copies.js";
import {bindBusinessInbox} from "../commerce/business-sellers.js";
import {decideCommunication,revokeCommunication} from "../commerce/communication-mandate.js";
import {decideCommunicationChannel} from "../commerce/communication-channel.js";
import {communicationEffects} from "../commerce/communication-effects.js";
import {acceptedProposalFor,latestProposal,recordProposalCapacity,reviseServiceProposal} from "../commerce/service-proposals.js";
import {issueServiceOrder} from "../commerce/service-orders.js";
import {businessSalesStatus} from "../integrations/business-sales.js";
import * as mcp from "../integrations/business-mcp.js";

const seller="archipelago-1234567890abcdef@composio.agentmail.to",buyer="buyer@example.invalid";
const serviceId="csv-cleanup",businessId="north",inbox=seller+".fixture";
let home:string;
afterEach(()=>{
  vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();
  if(home)rmSync(home,{recursive:true,force:true});
});

async function fixture(){
  home=mkdtempSync(join(tmpdir(),"quote-recovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  vi.stubGlobal("fetch",vi.fn(async()=>{throw Error("Unexpected external call");}));
  const now=Date.now(),expiresAt=now+86400000;
  const chief=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review",openRouterKey:"fixture"});
  const file=join(chief,"agent.json");
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
  setUnattended(chief,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
  privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:now}));
  vi.spyOn(mcp,"businessMcpConnected").mockReturnValue(true);
  const provider=vi.spyOn(mcp,"businessMcpCall").mockRejectedValue(Error("Unexpected call"));
  privateWrite("business-sales.json",JSON.stringify({market:"Australia",enabled:false,allowanceMills:100,
    reservedMills:0,pending:null,mailbox:{id:inbox,email:seller,expiresAt},mailboxName:null,
    lastPoll:now,cursor:null,receivedThrough:new Date(now).toISOString()}));
  withFinance(f=>{
    f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:seller,gst:"registered-taxable",approved:true});
    f.saveBudget({seedCents:4000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
  });
  selectServices([serviceId],0,catalogueRevision,true);
  decideOperation(true,0,true);
  reconcileVentures([{key:"demand:2",name:"North",brief:"CSV",startedAt:now,exposure:0,netCents:null,
    pending:true,completed:false,priority:1,evidence:"Fixture"}],now);
  recordProposalCapacity({serviceId,minutes:20,hourlyCents:6000,otherCents:200,availableMinutes:40,
    turnaroundHours:48,validUntil:now+30*86400000,evidence:"Measured fixture",approved:true});
  withSales(db=>{
    const parent=demandStore(db).start({serviceOnly:true,hypothesis:"Fixture parent",market:"AU",channel:"inbound",
      timeLimitMinutes:360,businessCeilingMills:100,offerVersion:"standard",lossLimitCents:0,usdRateCents:null,fxEvidence:null})!;
    db.prepare("INSERT INTO demand_experiments(id,parentId,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId) VALUES (2,?,'test','AU','inbound',?,60,1,?)").run(parent.id,Date.now(),serviceId);
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt) VALUES ('buyer','test','https://example.invalid','requested CSV cleanup',?,'qualified',?,?)").run(now,buyer,now);
    db.prepare("INSERT INTO demand_parallel_leads VALUES ('buyer',2)").run();
    copySchema(db);
    db.prepare("INSERT INTO business_copies(id,template,brand,identity,snapshot,experimentId) VALUES (?,?, 'North','north','{}',2)").run(businessId,serviceId);
    bindBusinessInbox(db,businessId,seller);
  });
  const scope={businessId,seller,offerId:serviceId};
  decideCommunication({...scope,channel:"email",recipients:[buyer],classes:["introduction"],maxPerRecipient:1,
    windowHours:24,maxPerWindow:1,expiresAt},0,true);
  decideCommunicationChannel({...scope,revision:1,lawfulBasis:"Requested quote",platformBasis:"Fixture rules",expiresAt,approved:true});
  const {id}=defaultSalesDraft("buyer");
  const first=withSales(db=>latestProposal(db,id)!);
  const revised=reviseServiceProposal({messageId:id,priceCents:3000,turnaroundHours:72,approved:true});
  if(revised.blocked)throw Error(revised.reason);
  const send=()=>salesService({action:"send",id,approved:true,qualifiedQuote:true,currency:"AUD"});
  return {id,provider,send,first,proposal:revised.proposal};
}

it("holds a revoked quote before the provider receives its body",async()=>{
  const {provider,send}=await fixture();
  revokeCommunication(businessId,seller,1);
  await expect(send()).rejects.toThrow(/authority/i);
  expect(provider).not.toHaveBeenCalled();
  expect(businessSalesStatus()).toMatchObject({reservedMills:0,pending:null});
});

it("recovers a lost quote acknowledgement by exact sent identity and accepts only the buyer's revised terms once",async()=>{
  const {id,provider,send,first,proposal}=await fixture();
  expect(first.revision).toBe(1);
  expect(proposal).toMatchObject({revision:2,priceCents:3000,currency:"AUD",turnaroundHours:72});
  const ledger=join(home,"fixture-receipt.json");
  let release!:()=>void,accepted!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const recorded=new Promise<void>(resolve=>{accepted=resolve;});
  provider.mockImplementation(async(tool,args)=>{
    if(tool!=="AGENT_MAIL_SEND_MESSAGE")throw Error("Unexpected tool");
    writeFileSync(ledger,JSON.stringify(args),{flag:"wx"});
    accepted();
    await gate;
    throw Error("Fixture accepted the message but the response was lost");
  });
  const dispatch=send();
  try{
    await Promise.race([dispatch,recorded]);
    await expect(send()).rejects.toThrow(/sales action is running/i);
    await expect(salesService({action:"check-sent",id})).rejects.toThrow(/sales action is running/i);
    expect(communicationEffects()).toMatchObject([{state:"sending",receipt:null}]);
  }finally{
    release();
    await expect(dispatch).rejects.toThrow(/unconfirmed/i);
  }
  const [effect]=communicationEffects();
  const key=effect.id+"@archipelago.local";
  expect(effect).toMatchObject({state:"unconfirmed",receipt:null,spec:{businessId,seller,recipient:buyer,body:proposal.body,slot:"proposal:"+id}});
  const sent=JSON.parse(readFileSync(ledger,"utf8"));
  expect(sent).toEqual({inbox_id:inbox,to:[buyer],labels:[key],headers:{"X-Archipelago-Message-ID":key},
    subject:effect.spec.subject,text:proposal.body});
  expect(provider).toHaveBeenCalledTimes(1);
  expect(businessSalesStatus()).toMatchObject({reservedMills:2,pending:{operation:"Send email "+key,mills:2}});

  revokeCommunication(businessId,seller,1);
  // Reload the service and mailbox modules against the same on-disk records.
  vi.resetModules();
  const restartedMcp=await import("../integrations/business-mcp.js");
  vi.spyOn(restartedMcp,"businessMcpConnected").mockReturnValue(true);
  const receipt={message_id:"accepted",thread_id:"thread",from:seller,to:sent.to,labels:["sent",key],subject:sent.subject,text:sent.text};
  let observed=receipt;
  const lookup=vi.spyOn(restartedMcp,"businessMcpCall").mockImplementation(async(tool,args)=>{
    if(tool==="AGENT_MAIL_LIST_MESSAGES"){
      expect(args).toEqual({inbox_id:inbox,labels:["sent",key],limit:2});
      return {data:{messages:[{message_id:receipt.message_id}]},chargeMills:0};
    }
    if(tool==="AGENT_MAIL_GET_MESSAGE"){
      expect(args).toEqual({inbox_id:inbox,message_id:receipt.message_id});
      return {data:observed,chargeMills:0};
    }
    if(tool==="AGENT_MAIL_GET_THREAD")return {data:{messages:[]},chargeMills:0};
    throw Error("Unexpected retry");
  });
  const restarted=await import("../dashboard/sales-service.js");
  const check=()=>restarted.salesService({action:"check-sent",id});
  await expect(restarted.salesService({action:"send",id,approved:true})).rejects.toThrow();
  const mismatches=[{subject:"Other quote"},{message_id:"different"},{text:first.body},{to:["other@example.invalid"]},{from:"foreign@example.invalid"},{labels:["sent","foreign"]}];
  for(const change of mismatches){
    observed={...receipt,...change};
    await expect(check()).rejects.toThrow(/not confirmed/i);
    expect(communicationEffects()).toMatchObject([{id:effect.id,state:"unconfirmed",receipt:null}]);
    expect(businessSalesStatus().pending?.mills).toBe(2);
  }
  observed=receipt;
  await check();
  await expect(check()).rejects.toThrow();
  await expect(restarted.salesService({action:"send",id,approved:true})).rejects.toThrow();
  expect(lookup.mock.calls.map(([tool])=>tool)).toEqual(Array(mismatches.length+1).fill(["AGENT_MAIL_LIST_MESSAGES","AGENT_MAIL_GET_MESSAGE"]).flat().concat("AGENT_MAIL_GET_THREAD"));
  expect(communicationEffects()).toMatchObject([{id:effect.id,state:"sent",receipt:{id:"accepted",threadId:"thread"}}]);
  expect(salesLead("buyer").messages).toMatchObject([{id,state:"sent",account:seller,providerId:"accepted",threadId:"thread"}]);
  expect(businessSalesStatus()).toMatchObject({reservedMills:2,reportedMills:0,pending:null});
  const req={leadId:"buyer",experimentId:2,serviceId,replyId:"accept",approved:true,inputApproved:true,input:"city,total\nPerth,10"};
  const reply={id:req.replyId,from:buyer,text:proposal.acceptance,receivedAt:Date.now()};
  expect(recordSalesReply("buyer",{...reply,from:"other@example.invalid"})).toBe(false);
  expect(recordSalesReply("buyer",{...reply,id:"obsolete",text:first.acceptance})).toBe(true);
  expect(()=>issueServiceOrder({...req,replyId:"obsolete"})).toThrow(/matching buyer/i);
  expect(recordSalesReply("buyer",{...reply,receivedAt:Date.now()})).toBe(true);
  expect(()=>issueServiceOrder({...req,experimentId:3})).toThrow(/matching buyer/i);
  const clock=vi.spyOn(Date,"now").mockReturnValue(proposal.expiresAt+1);
  try{expect(()=>issueServiceOrder(req)).toThrow(/proposal terms|capacity/i);}
  finally{clock.mockRestore();}
  const order=issueServiceOrder(req);
  expect(issueServiceOrder(req)).toEqual(order);
  expect(()=>issueServiceOrder({...req,input:"city,total\nSydney,20"})).toThrow(/changed/i);
  expect(acceptedProposalFor(order.reference)).toMatchObject({replyId:req.replyId,proposal});
  expect(withSales(db=>db.prepare("SELECT count(*) FROM service_orders").pluck().get())).toBe(1);
  expect(fetch).not.toHaveBeenCalled();
});
