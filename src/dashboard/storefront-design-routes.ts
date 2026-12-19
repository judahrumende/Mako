import { cataloguePreview, storefrontBuyerPage } from "../commerce/private-storefront.js";
import { localHost, sameLocalOrigin, send, type RouteHandler } from "./dashboard-http.js";

export const storefrontDesignRoutes:RouteHandler = async ({request,response,pathname,searchParams})=>{
  const buyer=/^\/buyer\/([a-zA-Z0-9_-]{1,150})\/(enquiry|checkout)$/.exec(pathname);
  if (buyer) {
    if (!localHost(request) || (request.method!=="GET" && !(request.method==="POST" && buyer[2]==="checkout" && sameLocalOrigin(request))))
      return send(response,403,"Local workspace only.");
    try {
      let credentials:{token:string}|undefined;
      if (request.method==="POST") {
        if (!request.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")) throw Error();
        let body="";
        for await (const chunk of request) { body+=String(chunk); if (body.length>1024) throw Error(); }
        const params=new URLSearchParams(body);
        credentials={token:params.get("token")??""};
      }
      const html=storefrontBuyerPage(buyer[1],buyer[2] as "enquiry"|"checkout",credentials);
      response.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
        "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff",
        "Content-Security-Policy":"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"});
      response.end(html);
    } catch { send(response,404,"Checkout unavailable."); }
    return;
  }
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
