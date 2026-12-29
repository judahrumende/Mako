import { cataloguePreview, storefrontBuyerPage } from "../commerce/private-storefront.js";
import { localHost, sameLocalOrigin, send, type RouteHandler } from "./dashboard-http.js";

function localBuyerSocket(request:Parameters<RouteHandler>[0]["request"]) {
  const remote=request.socket.remoteAddress;
  if (!remote || !["127.0.0.1","::1","::ffff:127.0.0.1"].includes(remote) || !localHost(request)) return false;
  const port=request.socket.localPort;
  if (!port) return false;
  try {
    const host=new URL("http://"+request.headers.host);
    return host.port===String(port) && (host.hostname==="127.0.0.1" || host.hostname==="localhost");
  } catch { return false; }
}
function proxiedBuyerRequest(request:Parameters<RouteHandler>[0]["request"]) {
  return Object.keys(request.headers).some(header=>
    /^(forwarded$|via$|x-forwarded-|x-real-ip$|x-original-|x-mako-|x-archipelago-|cf-connecting-ip$|true-client-ip$)/i.test(header));
}
function localBuyerPost(request:Parameters<RouteHandler>[0]["request"]) {
  return localBuyerSocket(request) && !proxiedBuyerRequest(request) && sameLocalOrigin(request);
}

export const storefrontDesignRoutes:RouteHandler = async ({request,response,pathname,searchParams})=>{
  const buyer=/^\/buyer\/([a-zA-Z0-9_-]{1,150})\/(enquiry|checkout)$/.exec(pathname);
  if (buyer) {
    if (!localBuyerSocket(request) || proxiedBuyerRequest(request) ||
        (request.method!=="GET" && !(request.method==="POST" && buyer[2]==="checkout" && localBuyerPost(request))))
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
        "Referrer-Policy":request.method==="GET" && buyer[2]==="checkout" ? "same-origin" : "no-referrer","X-Content-Type-Options":"nosniff",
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
