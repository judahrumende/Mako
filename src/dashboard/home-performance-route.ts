import {readBusinessPerformance} from "../commerce/business-performance.js";
import {localReadOrMutation, sendJson, type RouteContext} from "./dashboard-http.js";

export async function homePerformanceRoute({request,response,pathname}:RouteContext):Promise<void|false> {
  if (pathname!=="/api/home/business-performance") return false;
  if (request.method!=="GET" || !localReadOrMutation(request))
    return sendJson(response,403,{error:"Open Home on this computer."});
  try {
    const result=readBusinessPerformance();
    if (!result.available) return sendJson(response,503,{error:result.reason ?? "Business performance is unavailable."});
    return sendJson(response,200,result);
  } catch {
    return sendJson(response,503,{error:"Business performance is unavailable. Showing no new classification."});
  }
}
