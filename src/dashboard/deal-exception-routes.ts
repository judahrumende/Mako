import {inboundDealExceptions,decideInboundDeal} from "../commerce/scoped-inbound.js";
import {exceptionInbox,decideDealException} from "../commerce/deal-exceptions.js";
import {localReadOrMutation,readJsonBody,sendJson,type RouteHandler} from "./dashboard-http.js";

export const dealExceptionRoutes:RouteHandler=async({request,response,pathname})=>{
  if(pathname!=="/api/inbox/deal-exceptions")return false;
  if(!localReadOrMutation(request) || !["GET","POST"].includes(request.method??""))
    return sendJson(response,403,{error:"Local owner access required."});
  try{
    if(request.method==="GET")return sendJson(response,200,{exceptions:exceptionInbox(),inbound:inboundDealExceptions()});
    const b=await readJsonBody(request) as Parameters<typeof decideDealException>[0];
    if((b as unknown as {kind?:string}).kind==="inbound")
      return sendJson(response,200,decideInboundDeal(b as unknown as Parameters<typeof decideInboundDeal>[0]));
    return sendJson(response,200,decideDealException(b));
  }catch(error){
    return sendJson(response,409,{error:error instanceof Error?error.message:"Refresh the exception."});
  }
};
