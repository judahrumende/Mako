import {businessTemplates} from "./business-templates.js";
import {printableIds} from "./etsy-editions.js";
import {offerChannelContextFor} from "./offer-validation.js";

export type ChannelId="direct"|"partner"|"etsy"|"other";
export type ChannelStep={status:"automated"|"manual"|"unavailable"|"awaiting authority";detail:string};
export type ChannelComparison={
  id:ChannelId;name:string;status:"supported"|"awaiting authority"|"unavailable";
  demand:string;cost:string;settlement:string;eligibility:string;steps:ChannelStep[];
};
export type ChannelSelection={
  experimentId:number;preferred:ChannelId;selected:ChannelId|null;fallback:ChannelId|null;
  reason:string;fallbackCondition:string;comparisons:ChannelComparison[];
};

// This is a recommendation for private preparation. It conveys no authority to
// contact a buyer, publish a listing, spend money or release a deliverable.
export function channelSelectionFor(experimentId:number,now=Date.now()):ChannelSelection|undefined{
  const context=offerChannelContextFor(experimentId,now);
  if(!context)return;
  const {decision,serviceId,channel}=context;
  const template=businessTemplates.find(t=>t.id===serviceId);
  const marketplace=template?.channel.match(/etsy|gumroad|notion marketplace|amazon kdp|canva template storefront|teepublic|redbubble/i)?.[0];
  const printable=!!serviceId && printableIds.includes(serviceId);
  const preferred:ChannelId=channel==="partners" ? "partner" : marketplace?.toLowerCase()==="etsy" ? "etsy"
    : marketplace ? "other" : "direct";
  const validated=decision.decision==="test";
  const demand=validated
    ? "Dated buyer request · "+decision.source+" · "+new Date(decision.observedAt!).toISOString()
    : "No current validated buyer request.";
  const step=(status:ChannelStep["status"],detail:string):ChannelStep=>({status,detail});
  const comparisons:ChannelComparison[]=[
    {id:"direct",name:"Direct site and permitted enquiry",status:validated&&channel!=="partners"?"supported":"unavailable",
      demand:channel==="partners"?"No independently verified direct request.":demand,cost:"No marketplace fee is assumed. Bank, hosting and labour costs remain unverified.",
      settlement:"Bank settlement must match the exact order. Timing depends on the bank and is unverified.",
      eligibility:validated&&channel!=="partners"?"Approved offer and a recorded response route support private validation. Site launch requires separate authority.":"A fresh direct request and approved offer are required.",
      steps:[step("automated","Verify the built-in sample and eligible order output."),
        step("manual","Confirm buyer scope, price, input rights and permitted response route."),
        step("awaiting authority","Public launch, exact quote, payment and release retain their existing checks.")]},
    {id:"partner",name:"Partner referral",status:validated&&channel==="partners"?"supported":"awaiting authority",
      demand:validated&&channel==="partners"?demand+" · Partner request.":"No verified partner demand for this offer.",
      cost:"Referral fees and partner terms are unconfirmed. No fee is authorised.",
      settlement:"Depends on the agreed seller and payment terms. Timing is unverified.",
      eligibility:validated&&channel==="partners"?"Recorded partner response route supports private validation only.":"A willing partner, lawful response route and written terms are required.",
      steps:[step("manual","Verify the partner and the buyer's permission."),
        step("awaiting authority","Review any referral terms and fees before making commitments."),
        step("unavailable","No automatic partner account or referral payment integration.")]},
    {id:"etsy",name:"Etsy",status:printable?"awaiting authority":"unavailable",
      demand:"Template channel is a research hypothesis. No Etsy-specific demand is verified.",
      cost:"The existing publisher budgets USD 0.20 per listing or sold-unit renewal, plus applicable transaction, payment, tax and exchange fees. Confirm current total with the seller.",
      settlement:"Etsy handles checkout and deposits. Payout timing and holds are unverified.",
      eligibility:printable?"A static printable edition may be eligible after seller design, rights and shop checks.":"This offer is outside the supported printable editions.",
      steps:[step("manual","Seller reviews original design, listing, files, shop eligibility and fees."),
        step(printable?"awaiting authority":"unavailable","An exact seller review and Finance fee approval are required."),
        step(printable?"automated":"unavailable","Only an explicitly enabled, approved edition can use the existing Etsy publisher.")]},
  ];
  if(marketplace && preferred==="other")comparisons.push({
    id:"other",name:marketplace,status:"unavailable",
    demand:"Template channel is a research hypothesis. Platform demand is unverified.",
    cost:"Listing and transaction fees are unverified.",
    settlement:"Provider payout timing and holds are unverified.",
    eligibility:"No verified integration or seller eligibility for this platform.",
    steps:[step("manual","Review platform rules and seller eligibility."),
      step("unavailable","No automated publication or settlement adapter.")]});
  const supported=comparisons.filter(c=>c.status==="supported");
  const selected=supported.find(c=>c.id===preferred)?.id??supported.find(c=>c.id==="direct")?.id??supported[0]?.id??null;
  const fallback=selected!==preferred ? selected : supported.find(c=>c.id!==selected)?.id
    ?? (selected==="direct" ? "partner" : selected==="partner" ? "direct" : null);
  const fallbackCondition=!fallback ? "Find fresh buyer evidence before selecting another route."
    : fallback===selected ? "Use only for private validation while the preferred route remains unavailable."
    : comparisons.find(c=>c.id===fallback)?.status==="supported"
      ? "Recheck the recorded request and permission before switching."
      : "Conditional only. Verify a fresh request, permission and any written terms before switching.";
  const reason=!selected?"No supported route until fresh offer evidence and authority are available."
    :selected===preferred?"The recorded request supports private validation on the preferred route."
    :"The preferred route lacks verified seller authority or capability. Use the supported route for private validation.";
  return {experimentId,preferred,selected,fallback,reason,fallbackCondition,comparisons};
}
