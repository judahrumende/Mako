import {cancelSubscriptionOffer,createSubscriptionOffer,subscriptionBusinesses,subscriptionOffers,subscriptionRetention} from "../commerce/subscriptions.js";
import {localReadOrMutation,readJsonBody,sendJson,type RouteHandler} from "./dashboard-http.js";

export const subscriptionRoute:RouteHandler=async({request,response,pathname})=>{
  if(pathname!=="/api/subscriptions")return false;
  if(!localReadOrMutation(request) || !["GET","POST"].includes(request.method??""))
    return sendJson(response,403,{error:"Local owner access required."});
  try{
    let created;
    if(request.method==="POST"){
      const b=await readJsonBody(request,100000) as {businessId:string;buyer:string;input:string;approved:boolean};
      if("action" in b && b.action==="cancel"){
        const c=b as unknown as {id:string;approved:boolean};
        await cancelSubscriptionOffer(c.id,c.approved);
      }else created=createSubscriptionOffer(b);
    }
    sendJson(response,200,{businesses:subscriptionBusinesses(),offers:subscriptionOffers(),retention:subscriptionRetention(),created});
  }catch{sendJson(response,409,{error:"Check the Business, approved service, seller, provider and input."});}
};
