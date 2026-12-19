import { storefrontDesigns } from "./storefront-designs.js";
import { localDoopStatus, siteAuthorityFor } from "./doop-allocation.js";
import { businessSellerSummary } from "./business-sellers.js";
import { channelSelectionFor } from "./channel-selection.js";
import { offerDecisionFor } from "./offer-validation.js";
import { readFinanceProjection } from "../manual-finance.js";
import { serviceInvoice, serviceOrderReferenceForToken } from "./service-orders.js";
import { customerAcceptedBinding, customerCheckout } from "./customer-checkout.js";
import { operationStore } from "./commercial-mandate.js";

const brands = ["Afterchair","Good Muzzle","Stillroom","Splashlist","Slice Club","Cellfile","Patchbay","Club Calendar","First Circuit","Plotline"];
const prices = [19,22,15,6,7,5,19,9,9,19];
const esc = (v:string) => v.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
export type StorefrontBinding = {
  slot:number; brand:string; seller:string; priceCents:number; offer:string; sample:string;
  faq:string; terms:string; support:string; enquiry:string; checkout:string; revision:string;
  channel:"direct"; sellerAccepted:true;
};
const validPath = (s:string, action:string) => new RegExp("^/buyer/[a-zA-Z0-9_-]{1,150}/"+action+"$").test(s);
function design(slot:number) {
  if (!Number.isInteger(slot) || slot<0 || slot>=10) throw Error("Unknown design.");
  return storefrontDesigns[slot];
}
function notice(html:string, text:string) {
  return html.replace(/<body([^>]*)>/, (_,attrs)=>`<body${attrs}><aside style="padding:10px 18px;background:#242424;color:white;font:600 13px/1.4 system-ui">${text}</aside>`);
}
const previewScript = `<script>
document.querySelectorAll('[data-order],[data-enquiry]').forEach(b=>b.addEventListener('click',()=>document.querySelector(b.hasAttribute('data-order')?'#bound-order':'#bound-enquiry').showModal()));
document.addEventListener('click',e=>{const a=e.target.closest('a[href]');if(a && !a.getAttribute('href').startsWith('#') && !a.getAttribute('href').startsWith('/buyer/'))e.preventDefault()});
</script>`;
function dialogs(order:string,enquiry:string) {
  return `<dialog id="bound-order">${order}<form method="dialog"><button>Close</button></form></dialog><dialog id="bound-enquiry">${enquiry}<form method="dialog"><button>Close</button></form></dialog>`;
}
export function cataloguePreview(slot:number) {
  let html=design(slot);
  html=notice(html,'Private design preview · '+esc(brands[slot])+' · No payment or message will be sent');
  const nav='<nav aria-label="Design previews" style="display:flex;flex-wrap:wrap;gap:8px;padding:12px">'+brands.map((b,i)=>`<a href="/storefront-designs?slot=${i}" data-preview-link>${esc(b)}</a>`).join('')+'</nav>';
  // These links stay inside the local dashboard. The interaction guard permits them.
  html=html.replace('</body>',nav+dialogs(`<h3>${esc(brands[slot])}</h3><p>A$${prices[slot]}.00 AUD · Design preview only.</p><p>No payment or message will be sent.</p>`, '<h3>Enquiry preview</h3><p>No payment or message will be sent.</p>')+previewScript.replace("!a.getAttribute('href').startsWith('/buyer/')","!a.getAttribute('href').startsWith('/buyer/') && !a.hasAttribute('data-preview-link')")+'</body>');
  return html;
}
// Pure presentation adapter. The caller must obtain its binding through
// authorizedStorefront, which checks current seller and channel authority.
export function renderPrivateStorefront(b:StorefrontBinding) {
  if (!b || b.channel!=="direct" || b.sellerAccepted!==true || !b.revision ||
    ![b.brand,b.seller,b.offer,b.sample,b.faq,b.terms,b.support].every(v=>typeof v==="string" && v.trim().length>0 && v.length<=4000) ||
    !Number.isSafeInteger(b.priceCents) || b.priceCents<1 || !validPath(b.enquiry,"enquiry") || !validPath(b.checkout,"checkout") || b.enquiry.replace(/enquiry$/, "checkout")!==b.checkout)
    throw Error("A complete authorised direct seller binding is required.");
  const price="A$"+(b.priceCents/100).toFixed(2);
  // Substitute only HTML text and attributes. Script and style contents remain
  // constant, even when a brand contains quotes, dollar signs or line breaks.
  let html=design(b.slot).split(/(<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>)/gi)
    .map((part,i)=>i%2 ? part : part
      .replaceAll(brands[b.slot],()=>esc(b.brand))
      .replaceAll(brands[b.slot].toUpperCase(),()=>esc(b.brand.toUpperCase()))
      .replaceAll("A$"+prices[b.slot],()=>price)).join("");
  html=html.replace(/<title>[\s\S]*?<\/title>/,()=>`<title>${esc(b.brand)} · ${esc(b.offer)}</title>`);
  html=html.replace(/<h1[^>]*>[\s\S]*?<\/h1>/, ()=>`<h1>${esc(b.offer)}</h1>`);
  // Keep the visual study and its interactive examples while binding the
  // commercial offer and terms to the current Business.
  html=html.replace(/(<h1>[\s\S]*?<\/h1>)([\s\S]*?)<p[^>]*>[\s\S]*?<\/p>/,
    (_,heading,between)=>heading+between+`<p>${esc(b.sample)}</p>`);
  const info=`<section class="faq section" id="offer"><div class="wrap gap"><small>Digital delivery / AUD</small>
    <h2>${esc(b.offer)}</h2><p>${price} AUD · ${esc(b.seller)}</p><p>${esc(b.terms)}</p><h3>Offer sample</h3><p style="white-space:pre-wrap">${esc(b.sample)}</p>
    <button type="button" data-order>Review order · ${price}</button>
    <div id="faq"><h3>FAQ</h3><details><summary>What do I need?</summary><p>${esc(b.faq)}</p></details>
    <details><summary>Need help?</summary><p>Support · ${esc(b.support)}</p><button type="button" data-enquiry>Enquire</button></details></div>
    </div></section>`;
  html=html.replace(/(<(?:section|div)\b[^>]*\bid="sample"[^>]*>)/,(_,tag)=>'<aside style="padding:12px 5vw">Interactive design illustration</aside>'+tag);
  html=html.replace(/<section\b[^>]*\bid="offer"[^>]*>[\s\S]*?<\/section>/,()=>info);
  html=html.replaceAll('Preview order','Review order');
  html=notice(html,'Private storefront · '+esc(b.brand));
  const order=`<h3>${esc(b.offer)}</h3><p>${price} AUD · ${esc(b.seller)}</p><p>${esc(b.terms)}</p><a href="${esc(b.checkout)}">Review checkout</a>`;
  const enquiry=`<h3>Enquiry</h3><p>Contact ${esc(b.seller)} about ${esc(b.offer)}.</p><p>Support · ${esc(b.support)}</p><a href="${esc(b.enquiry)}">Continue to enquiry</a>`;
  return html.replace('</body>',()=>dialogs(order,enquiry)+previewScript+'</body>');
}
function currentBusiness(businessId:string) {
  const authority=siteAuthorityFor(businessId);
  if (!authority) throw Error("Business is not eligible for private generation.");
  const row=operationStore(false,db=>db.prepare<[string],{key:string}>("SELECT key FROM ventures WHERE id=? AND state!='retired'").get(businessId));
  if (!row || !/^demand:[1-9][0-9]*$/.test(row.key)) throw Error("Business is unavailable.");
  const trial=Number(row.key.slice(7)), decision=offerDecisionFor(trial);
  const channel=channelSelectionFor(trial), seller=businessSellerSummary(businessId)?.seller;
  const identity=readFinanceProjection((_db,f)=>f.businessIdentity());
  const item=seller?.catalogue[0];
  if (!decision || !seller?.inbox || !item || !identity || channel?.selected!=="direct" ||
      !channel.comparisons.some(c=>c.id==="direct" && c.status==="supported"))
    throw Error("An eligible direct channel and accepted seller are required.");
  return {authority,decision,seller,identity,item,trial};
}
export function authorizedStorefront(businessId:string, slot:number) {
  const {authority,decision,seller,identity,item}=currentBusiness(businessId);
  const assignment=localDoopStatus().assignments.find(a=>a.businessId===businessId);
  if (!assignment || assignment.revision!==authority.revision ||
      (assignment.slot===null ? slot!==0 : assignment.slot!==slot))
    throw Error("The design must match the current private canvas assignment.");
  const base="/buyer/"+businessId;
  return renderPrivateStorefront({slot,brand:seller.brand,seller:identity.name,priceCents:item.priceCents,
    offer:item.name,sample:decision.sample,revision:authority.revision,channel:"direct",sellerAccepted:true,
    enquiry:base+"/enquiry",checkout:base+"/checkout",faq:"Required inputs · "+item.scope,
    terms:"Scope and delivery time are confirmed in the accepted quote. Payment and release follow the agreed terms.",
    support:seller.inbox!});
}
// Read-only buyer projection for the isolated preview listener. No payment
// is created here. Existing checkout links are revealed only for the matching
// accepted proposal and buyer, and only while the checkout remains open.
export function storefrontBuyerPage(businessId:string, action:"enquiry"|"checkout", credentials?:{token:string}) {
  const {seller,identity,item,trial}=currentBusiness(businessId);
  const address=seller.inbox!;
  const mail="mailto:"+address+"?subject="+encodeURIComponent("["+seller.brand+"] "+item.name+" enquiry")+
    "&body="+encodeURIComponent("Please send me a quote for "+item.name+". You may reply about this enquiry only.");
  let content=action==="enquiry"
    ? `<h1>Enquiry</h1><p>${esc(item.name)} · ${esc(identity.name)}</p><a href="${esc(mail)}">Open email draft</a>`
    : `<h1>Review checkout</h1><p>Use the private code from your invoice link.</p><form method="post"><label>Private invoice code <input name="token" required autocomplete="off"></label><button>Find accepted checkout</button></form>`;
  if (credentials) {
    const reference=serviceOrderReferenceForToken(credentials.token);
    const b=reference ? customerAcceptedBinding(reference) : null;
    if (action!=="checkout" || !b || b.experimentId!==trial || b.business!==seller.brand ||
        b.seller.abn!==identity.abn ||
        b.expiresAt<=Date.now()) throw Error("Checkout unavailable.");
    const c=customerCheckout(b.reference);
    const active=c && c.state==="open" && c.expiresAt>Date.now() && JSON.stringify(c.binding)===JSON.stringify(b) ? c : null;
    const url=active && ["stripe","paypal","onlinepay"].includes(active.provider) ? active.hostedUrl : null;
    if (url && (active?.provider==="onlinepay" || /^https:\/\/checkout\.stripe\.com\//.test(url) || (active?.provider==="paypal" && /^https:\/\/www\.(sandbox\.)?paypal\.com\//.test(url))))
      content=`<h1>Accepted checkout</h1><p>${esc(identity.name)} · ${esc(b.currency)} $${(b.amountCents/100).toFixed(2)}</p>
        ${active?.mode==="test"?"<p>Test checkout · no real payment.</p>":""}<a href="${esc(url)}">Continue to hosted checkout</a>`;
    else if (active?.provider==="bank")
      content=`<h1>Accepted invoice</h1><pre>${esc(serviceInvoice(b.reference).invoice)}</pre>`;
    else content="<h1>Checkout unavailable</h1><p>Contact the seller for the approved payment route.</p>";
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(seller.brand)}</title><main>${content}<p>Support · ${esc(address)}</p></main></html>`;
}
