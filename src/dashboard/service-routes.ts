import {retentionSnapshot} from "../commerce/customer-retention.js";
import {buyerPortalOwnerRoute} from "./buyer-portal-route.js";
import {serviceInput} from "../commerce/service-samples.js";
import {customerCheckout,customerCheckoutAvailability,startCustomerCheckout,reconcileCustomerCheckout} from "../commerce/customer-checkout.js";
import {customerOnlinePayConfig} from "./onlinepay.js";
import {matchCustomerBankEvidence} from "../commerce/customer-payment-ledger.js";
import {fulfilService,verifyService} from "../commerce/service-catalog.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";
import { runningDeliveryOrigin, sendArtifact } from "./service-delivery.js";
import { catalogueRevision, recordServiceCost, recordServiceCostComponent, recordServiceLabor, selectServices, serviceCosts, serviceCostComponents, serviceLabor, serviceMandate } from "../commerce/service-mandate.js";
import { allServices as services } from "../commerce/service-catalog.js";
import { rankServices, serviceSignals } from "../commerce/service-discovery.js";
import {resolveMilestoneCorrection,acceptMilestoneDelivery,confirmMilestonePayment,reverseMilestonePayment, acceptServiceDelivery, confirmServicePayment, fulfilServiceOrders, issueServiceOrder, previewServiceOrder, resumeServiceOrder, reverseServicePayment, serviceInvoice, serviceOrders } from "../commerce/service-orders.js";
import { acceptanceLine, quotedEdition, serviceQuoteSchema } from "../commerce/service-quotes.js";
import {acceptedProposals,latestProposal, proposalReview, recordProposalCapacity, reviseServiceProposal} from "../commerce/service-proposals.js";
import { demandStore } from "../sales-demand.js";
import { withSales } from "../sales-store.js";

function status(){
  const mandate=serviceMandate();
  const costs=serviceCosts();
  const components=serviceCostComponents();
  const labor=serviceLabor();
  const proposals=acceptedProposals();
  const orders=serviceOrders().map(o=>({...o,milestones:o.milestones?.map(s=>({...s,
    checkout:customerCheckout(s.reference),stripe:customerCheckoutAvailability(s.reference),
    paypal:customerCheckoutAvailability(s.reference,"paypal"),
    onlinepay:(()=>{try{const c=customerOnlinePayConfig(proposals.get(o.reference)?.seller.abn??"");
      return {state:"configured",mode:c.mode};}catch{return {state:"unavailable",mode:null};}})()})),costCents:costs.get(o.reference)??null,
    acceptedProposal:proposals.get(o.reference)??null,
    checkout:customerCheckout(o.reference),stripe:customerCheckoutAvailability(o.reference),paypal:customerCheckoutAvailability(o.reference,"paypal"),
    onlinepay:(()=>{try{const b=customerCheckout(o.reference)?.binding; const abn=b?.seller.abn??proposals.get(o.reference)?.seller.abn;
      const c=customerOnlinePayConfig(abn??"");return {state:"configured",mode:c.mode};
    }catch{return {state:"unavailable",mode:null};}})(),costComponents:components.get(o.reference)??null,ownerMinutes:labor.get(o.reference)?.minutes??0,
    laborCostCents:labor.get(o.reference)?.costCents??0,ownerLabor:labor.get(o.reference)?.entries??[]}));
  const issued=new Set(orders.map(o=>o.replyId));
  const requests=withSales(db=>{
    demandStore(db);serviceQuoteSchema(db);
    return db.prepare<[],{leadId:string;replyId:string;messageId:string;serviceId:string;experimentId:number;organization:string;reply:string}>(`
      SELECT m.id messageId,m.leadId,r.id replyId,q.serviceId,q.experimentId,l.organization,substr(r.text,1,1000) reply
      FROM service_quotes q JOIN sales_messages m ON q.messageId=m.id
      JOIN sales_leads l ON l.id=m.leadId JOIN sales_replies r ON r.leadId=m.leadId
      WHERE m.state='sent' AND l.stage='qualified' AND r.receivedAt BETWEEN m.sentAt AND q.expiresAt
      AND lower(r."from")=lower(l.email) AND NOT EXISTS(SELECT 1 FROM sales_replies newer
        WHERE newer.leadId=r.leadId AND newer.receivedAt>r.receivedAt)
      ORDER BY r.receivedAt DESC`).all().filter(r=>{
        const service=services.find(s=>s.id===r.serviceId);
        return service && !issued.has(r.replyId) && r.reply.split(/\r?\n/,1)[0].trim()===
          (latestProposal(db,r.messageId)?.acceptance??acceptanceLine(r.serviceId,service.priceCents,quotedEdition(db,r.messageId)));
      }).slice(0,50).map(({messageId,...r})=>{
        const edition=quotedEdition(db,messageId);
        return edition?{...r,reply:edition.title+" · Fixed edition. Leave source text empty.\n"+r.reply}:r;
      });
  });
  return {...mandate,catalogue:catalogueRevision,services,orders,requests,retention:retentionSnapshot(),proposals:proposalReview(),
    ranks:rankServices(mandate.ids,serviceSignals(mandate.ids)),deliveryConfigured:!!runningDeliveryOrigin()};
}

function invoice(ticket:ReturnType<typeof serviceInvoice>){
  const origin=runningDeliveryOrigin();
  const url=origin?origin+"/download#"+ticket.token:null;
  const checkout=customerCheckout(ticket.reference);
  const paymentUrl=(checkout && ["stripe","paypal","onlinepay"].includes(checkout.provider))?checkout.hostedUrl:null;
  const text=(checkout && ["stripe","paypal","onlinepay"].includes(checkout.provider))?ticket.invoice.replace(/Bank: Westpac\nAccount name: [^\n]*\nBSB: [^\n]*\nAccount: [^\n]*\n?/,"")+
    (paymentUrl?(checkout.mode==="test"?"\nTEST checkout · no real payment\n":"\nPay online\n")+paymentUrl:"\nHosted checkout is not yet available."):ticket.invoice;
  return {...ticket,url,paymentUrl,checkoutMode:checkout?.mode??null,invoice:text+(url?"\n\nPrivate download after cleared payment and processing\n"+url:"")};
}

export const serviceRoute:RouteHandler=async(context)=>{
  if(await buyerPortalOwnerRoute(context))return;
  const {request,response,pathname}=context;
  const sample=/^\/api\/commercial-operation\/example\/([a-z0-9-]+)$/.exec(pathname);
  if(sample){
    if(request.method!=="GET" || !localReadOrMutation(request))return sendJson(response,403,{error:"Local access required."});
    const service=services.find(s=>s.id===sample[1]);
    if(!service)return sendJson(response,404,{error:"No service example."});
    const input=serviceInput(service.id);
    const output=fulfilService(service.id,input);
    if(!verifyService(service.id,input,output))return sendJson(response,409,{error:"Check sample output."});
    return sendArtifact(response,{...output,filename:"sample-"+output.filename});
  }
  const file=pathname==="/api/commercial-operation/service-file";
  if(!file && pathname!=="/api/commercial-operation/services")return false;
  if(!localReadOrMutation(request) || (request.method!=="POST" && (file||request.method!=="GET")))
    return sendJson(response,403,{error:"Local owner access required."});
  try{
    let detail={};
    if(request.method==="POST"){
      const b=await readJsonBody(request,410000) as Record<string,unknown>;
      if(file)return sendArtifact(response,previewServiceOrder(b.token as string,b.ordinal as number|undefined));
      const reference=b.reference as string,approved=b.approved===true;
      switch(b.action){
        case "capacity":
          recordProposalCapacity({serviceId:b.serviceId as string,minutes:b.minutes as number,hourlyCents:b.hourlyCents as number,
            otherCents:b.otherCents as number,availableMinutes:b.availableMinutes as number,turnaroundHours:b.turnaroundHours as number,
            validUntil:b.validUntil as number,evidence:b.evidence as string,approved,
            currency:b.currency as "AUD"|"USD"|undefined,maxPriceCents:b.maxPriceCents as number|undefined,
            taxBps:b.taxBps as number|undefined,taxEvidence:b.taxEvidence as string|undefined});break;
        case "revise":
          if(Object.prototype.hasOwnProperty.call(b,"scope"))
            throw Error("Service scope is fixed by the approved catalogue.");
          if(!Number.isSafeInteger(b.expectedRevision) || (b.expectedRevision as number)<0)
            throw Error("Proposal changed. Refresh before revising.");
          detail=reviseServiceProposal({messageId:b.messageId as string,priceCents:b.priceCents as number,
            turnaroundHours:b.turnaroundHours as number,deliveryBy:b.deliveryBy as string|undefined,
            expectedRevision:b.expectedRevision as number,currency:b.currency as "AUD"|"USD"|undefined,approved,
            claims:b.claims,commitments:b.commitments,milestones:b.milestones});break;
        case "select":{
          selectServices(b.ids as string[],b.version as number,b.catalogue as string,b.confirmed===true);
          if(serviceMandate().ids.length)withSales(db=>db.transaction(()=>{
            const store=demandStore(db);
            if(store.current())return;
            store.start({serviceOnly:true,hypothesis:"Validate approved digital services using inbound requests",market:"Worldwide",
              channel:"inbound",timeLimitMinutes:360,businessCeilingMills:0,offerVersion:"standard",lossLimitCents:0,usdRateCents:null,fxEvidence:null});
          }).immediate());
          break;
        }
        case "issue": detail=invoice(issueServiceOrder({leadId:b.leadId as string,replyId:b.replyId as string,
          serviceId:b.serviceId as string,experimentId:b.experimentId as number,input:b.input as string,
          approved,inputApproved:b.inputApproved===true}));break;
        case "invoice":detail=invoice(serviceInvoice(reference));break;
        case "checkout":
          await startCustomerCheckout({reference,provider:b.provider as "stripe"|"paypal"|"bank"|"onlinepay",approved});
          detail=invoice(serviceInvoice(reference));break;
        case "reconcile-checkout":
          if(!approved)throw Error("Confirm the provider check.");
          await reconcileCustomerCheckout(reference);
          fulfilServiceOrders();break;
        case "match-bank-evidence":
          matchCustomerBankEvidence({reference,approved,paymentId:b.paymentId as string,
            statementId:b.statementId as string,sellerAbn:b.sellerAbn as string});break;
        case "confirm":
          confirmServicePayment({reference,approved,statementId:b.statementId as string,amountAud:b.amountAud as string,date:b.date as string});
          fulfilServiceOrders();break;
        case "confirm-milestone":
          confirmMilestonePayment({reference,approved,statementId:b.statementId as string,amountAud:b.amountAud as string,date:b.date as string});break;
        case "reverse-milestone":reverseMilestonePayment(reference,b.reason as string,approved);break;
        case "resolve-milestone-correction":resolveMilestoneCorrection(reference,b.evidence as string,approved);break;
        case "accept-milestones":acceptMilestoneDelivery(reference,b.evidence as string,approved);break;
        case "reverse":reverseServicePayment({reference,approved,reason:b.reason as string});break;
        case "resume-service":
          resumeServiceOrder(reference,approved,b.evidence as string);
          fulfilServiceOrders();break;
        case "accept":
          acceptServiceDelivery({reference,approved,evidence:b.evidence as string});break;
        case "cost":
          if(!approved || !serviceOrders().some(o=>o.reference===reference && o.transmittedAt && o.paid && !o.reversed && !o.review))
            throw Error("Check delivery and payment.");
          recordServiceCost(reference,b.cents as number,b.evidence as string);break;
        case "owner-labor":
          if(!approved || !serviceOrders().some(o=>o.reference===reference && o.transmittedAt && o.paid && !o.reversed && !o.review))
            throw Error("Check delivery and payment.");
          recordServiceLabor({reference,minutes:b.minutes as number,hourlyCents:b.hourlyCents as number,
            sourceId:b.sourceId as string,evidence:b.evidence as string,approved});break;
        case "cost-component":
          if(!approved || !serviceOrders().some(o=>o.reference===reference && o.transmittedAt && o.paid && !o.reversed && !o.review))
            throw Error("Check delivery and payment.");
          recordServiceCostComponent({reference,category:b.category as "acquisition"|"fee",cents:b.cents as number,
            sourceId:b.sourceId as string,evidence:b.evidence as string,approved});break;
        default:throw Error("Unknown action.");
      }
    }
    sendJson(response,200,{...status(),...detail});
  }catch{
    sendJson(response,409,{error:"Check the service, accepted terms, input format and payment records. Refresh before retrying."});
  }
};
