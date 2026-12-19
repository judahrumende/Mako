import { cataloguePreview } from "../commerce/private-storefront.js";
import { localHost, send, type RouteHandler } from "./dashboard-http.js";

export const storefrontDesignRoutes:RouteHandler = async ({request,response,pathname,searchParams})=>{
  if (pathname!=="/storefront-designs") return false;
  if (request.method!=="GET" || !localHost(request)) return send(response,403,"Local workspace only.");
  const slot=searchParams.get("slot")??"0";
  if (!/^[0-9]$/.test(slot)) return send(response,404,"Unknown design.");
  const html=cataloguePreview(Number(slot));
  response.writeHead(200,{
    "Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
    "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",
    "Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data: https://doop.design; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
  });
  response.end(html);
};
