import {recordCustomerIndependence} from "../commerce/customer-independence.js";
import { readPortfolioScoreboard } from "../commerce/portfolio-scoreboard.js";
import { recordBankEvidence, type BankAttestation } from "../commerce/portfolio-bank-evidence.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";

export const scoreboardRoute:RouteHandler=async({pathname,request,response})=>{
  if(pathname!=="/api/portfolio-scoreboard" && pathname!=="/api/portfolio-scoreboard/bank-evidence" && pathname!=="/api/portfolio-scoreboard/independence")return false;
  if(process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN || !localReadOrMutation(request))
    return sendJson(response,403,{error:"Local portfolio Owner access required."});
  try{
    if(pathname==="/api/portfolio-scoreboard" && request.method==="GET")
      return sendJson(response,200,readPortfolioScoreboard());
    if(pathname==="/api/portfolio-scoreboard/bank-evidence" && request.method==="POST")
      return sendJson(response,200,recordBankEvidence(await readJsonBody(request,1_000_000) as BankAttestation));
    if(pathname==="/api/portfolio-scoreboard/independence" && request.method==="POST"){
      const input=await readJsonBody(request) as Parameters<typeof recordCustomerIndependence>[0];
      return sendJson(response,200,{id:recordCustomerIndependence(input)});
    }
    return sendJson(response,405,{error:"Method not allowed."});
  }catch{
    return sendJson(response,400,{error:"Evidence unavailable or reconciliation invalid. Check the statement and current payment evidence."});
  }
};
