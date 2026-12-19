import { storefrontDesigns } from "./storefront-designs.js";
import { siteAuthorityFor } from "./doop-allocation.js";
import { businessSellerSummary } from "./business-sellers.js";
import { channelSelectionFor } from "./channel-selection.js";
import { offerDecisionFor } from "./offer-validation.js";
import { operationStore } from "./commercial-mandate.js";

const brands = ["Afterchair","Good Muzzle","Stillroom","Splashlist","Slice Club","Cellfile","Patchbay","Club Calendar","First Circuit","Plotline"];
const prices = [19,22,15,6,7,5,19,9,9,19];
const esc = (v:string) => v.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
export type StorefrontBinding = {
  slot:number; brand:string; seller:string; priceCents:number; offer:string; sample:string;
  faq:string; terms:string; support:string; enquiry:string; checkout:string; revision:string;
  channel:"direct"; sellerAccepted:true;
};
const validPath = (s:string) => /^\/buyer\/[a-zA-Z0-9/_-]+$/.test(s) && !s.includes("//");
function design(slot:number) {
  if (!Number.isInteger(slot) || slot<0 || slot>=10) throw Error("Unknown design.");
  return storefrontDesigns[slot];
}
function notice(html:string, text:string) {
  return html.replace(/<body([^>]*)>/, `<body$1><aside style="padding:10px 18px;background:#242424;color:white;font:600 13px/1.4 system-ui">${text}</aside>`);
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
    !Number.isSafeInteger(b.priceCents) || b.priceCents<1 || !validPath(b.enquiry) || !validPath(b.checkout))
    throw Error("A complete authorised direct seller binding is required.");
  const price="A$"+(b.priceCents/100).toFixed(2);
  let html=design(b.slot).replaceAll(brands[b.slot],esc(b.brand))
    .replaceAll(brands[b.slot].toUpperCase(),esc(b.brand.toUpperCase()))
    .replaceAll("A$"+prices[b.slot],price);
  html=html.replace(/<h1[^>]*>[\s\S]*?<\/h1>/, `<h1>${esc(b.offer)}</h1>`);
  const info=`<section id="seller-terms" class="section"><div class="wrap gap"><h2>Offer and delivery terms</h2><p>${esc(b.offer)} · ${price} AUD</p><p>Seller · ${esc(b.seller)}</p><h3>Sample</h3><p>${esc(b.sample)}</p><h3>FAQ</h3><p>${esc(b.faq)}</p><h3>Delivery terms</h3><p>${esc(b.terms)}</p><p>Support · ${esc(b.support)}</p></div></section>`;
  html=html.replace('</main>',info+'</main>');
  html=notice(html,'Private storefront · '+esc(b.brand));
  const order=`<h3>${esc(b.offer)}</h3><p>${price} AUD · ${esc(b.seller)}</p><p>${esc(b.terms)}</p><a href="${esc(b.checkout)}">Review checkout</a>`;
  const enquiry=`<h3>Enquiry</h3><p>Contact ${esc(b.seller)} about ${esc(b.offer)}.</p><p>Support · ${esc(b.support)}</p><a href="${esc(b.enquiry)}">Continue to enquiry</a>`;
  return html.replace('</body>',dialogs(order,enquiry)+previewScript+'</body>');
}
export function authorizedStorefront(businessId:string, slot:number, routes:{
  enquiry:string; checkout:string; terms:string; faq:string; support:string;
}) {
  const authority=siteAuthorityFor(businessId);
  if (!authority) throw Error("Business is not eligible for private generation.");
  const row=operationStore(false,db=>db.prepare<[string],{key:string}>("SELECT key FROM ventures WHERE id=? AND state!='retired'").get(businessId));
  if (!row || !/^demand:[1-9][0-9]*$/.test(row.key)) throw Error("Business is unavailable.");
  const trial=Number(row.key.slice(7)), decision=offerDecisionFor(trial);
  const channel=channelSelectionFor(trial), seller=businessSellerSummary(businessId)?.seller;
  const item=seller?.catalogue[0];
  if (!decision || !seller?.inbox || !item || channel?.selected!=="direct" ||
      !channel.comparisons.some(c=>c.id==="direct" && c.status==="supported"))
    throw Error("An eligible direct channel and accepted seller are required.");
  return renderPrivateStorefront({slot,brand:seller.brand,seller:seller.brand,priceCents:item.priceCents,
    offer:item.name,sample:decision.sample,revision:authority.revision,channel:"direct",sellerAccepted:true,...routes});
}
