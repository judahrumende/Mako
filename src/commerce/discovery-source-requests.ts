import {assessDemand} from "./buying-request-demand.js";
import {buyingRequestRestrictionInStore} from "./buying-request-restrictions.js";
import {operationStore} from "./commercial-mandate.js";
import { approvedServiceIds,serviceMandate } from "./service-mandate.js";
import { publicRequestRows, publicRequestCurrent } from "./public-request-records.js";
import type { DiscoverySource } from "./discovery-scheduler.js";
export { importPublicRequest } from "./public-request-records.js";
const day=86_400_000;

function requestScope(businessId:string,version=serviceMandate().version){
  return {key:"owner-public-requests-v2:"+version+":"+businessId,permission:"Owner-attested public request snapshots for this Business",
    dailyPages:400,dailyCostCents:0,pageCostCents:0,intervalMs:1000};
}

export const requestsSource:DiscoverySource={
  localBulk:true,id:"public-buying-requests",kind:"requests",
  inventoryBatch(businessIds){
    return operationStore(false,db=>{
      const result=new Map<string,NonNullable<ReturnType<DiscoverySource["inventory"]>>>();
      if(!businessIds.length || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='public_request_observations'").get())return result;
      const rows=db.prepare<[string],{businessId:string}>(`SELECT DISTINCT businessId FROM public_request_observations
        WHERE businessId IN (SELECT value FROM json_each(?))`).all(JSON.stringify(businessIds));
      const version=serviceMandate().version;
      for(const {businessId} of rows)result.set(businessId,requestScope(businessId,version));
      return result;
    });
  },
  inventory(businessId){
    if(!publicRequestRows(businessId).length)return;
    return requestScope(businessId);
  },
  remaining(businessId,cursor,now){
    const services=approvedServiceIds();
    if(!services.length)return 0;
    return operationStore(false,db=>{
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='public_request_observations'").get())return 0;
      return db.prepare<[string,number,number,number,string],{n:number}>(`SELECT count(*) n FROM public_request_observations o
        WHERE o.businessId=? AND o.seq>? AND o.deadline>? AND o.disposition='eligible'
        AND o.observedAt>=? AND o.serviceId IN (SELECT value FROM json_each(?))
        AND NOT EXISTS(SELECT 1 FROM public_request_observations n WHERE n.businessId=o.businessId
          AND n.requestKey=o.requestKey AND n.seq>o.seq)`).get(businessId,Number(cursor??0),now,now-30*day,JSON.stringify(services))!.n;
    });
  },
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    if(scope.key!==requestScope(businessId).key || (cursor!==null && !/^\d+$/.test(cursor)))
      throw Error("Invalid public request scope.");
    const rows=publicRequestRows(businessId,Number(cursor??0),501);
    const page=rows.slice(0,500);
    const allowed=approvedServiceIds();
    return {exhausted:rows.length<=500,nextCursor:page.length?String(page[page.length-1].seq):cursor,costCents:0,
      prospects:operationStore(false,db=>page.flatMap(r=>{
        if(!publicRequestCurrent(r) || !allowed.includes(r.serviceId))return [];
        const demand=assessDemand(r.text,r.serviceId);
        if(demand.decision!=="verified")return [];
        return [{identity:r.identity,intentKey:r.source,source:r.source,observedAt:r.observedAt,
          fit:"Explicit public request for "+r.serviceId,demand,need:r.text,sourceKind:"request" as const,
          offerId:r.serviceId,fitEvidence:"supported" as const,deadline:r.deadline,contact:buyingRequestRestrictionInStore(db,r)?.contact??"unknown" as const}];
      }))};
  }
};
