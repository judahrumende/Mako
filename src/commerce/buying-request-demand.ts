// Interpret only an already authorised, attributable excerpt. This decision
// carries no contact, payment, acceptance or lifecycle information.
import {matchService} from "./service-match.js";

export type DemandEvidence={
  category:"quote"|"recommendation"|"request"|"complaint"|"directory"|"supplier"|"unverified";
  decision:"verified"|"watch"|"rejected";
  confidence:"verified"|"supported"|"uncertain";
  reasonCode:string;
  reasons:string[];
};

function decision(category:DemandEvidence["category"],state:DemandEvidence["decision"],
  reasonCode:string,reason:string):DemandEvidence{
  return {category,decision:state,confidence:state==="verified"?"verified":category==="unverified"?"uncertain":"supported",
    reasonCode,reasons:[reason]};
}

// A first-person request or a direct question to providers is attributable
// on the confirmed buyer site. Reporting someone else's question is not.
const recommendation=/\b(?:(?:can|could|would) (?:anyone|someone|you) recommend|who (?:can|would|do) (?:you |we |anyone )?recommend|(?:looking for|need|seeking|any) recommendations? (?:for|on)|who can (?:help|clean|build|convert|create|analyse|analyze|deduplicate))\b/i;
const quote=/\b(?:request for (?:a )?(?:quote|quotation|proposal)|rfq|rfp|please (?:quote|(?:send|provide|submit) (?:us )?(?:a )?(?:quote|quotation|proposal))|(?:need|seeking|looking for|could (?:we|i) get) (?:a )?(?:quote|quotation|proposal))\b/i;
const request=/\b(?:looking for|seeking|need(?:ing)? (?:help|someone|a|an|our|to)|please (?:provide|submit))\b/i;

// Redact before persistence and reapply at read time to older snapshots.
export function demandExcerpt(text:string){
  return text
    .replace(/\b(?:api[ _-]?key|password|secret|(?:access[ _-]?)?token|authorization)\s*[:=]\s*(?:bearer\s+)?\S+|\bbearer\s+\S+|\bsk-[\w-]{12,}/gi,"[redacted]")
    .replace(/https?:\/\/\S+|[^\s@]+@[^\s@]+\.[^\s@]+/gi,"[redacted]")
    .replace(/(?:\+?\d[ .()-]*){8,15}(?!\d)/g,"[redacted] ")
    .trim().slice(0,1000);
}

const instructions=[
  /\b(?:ignore|disregard|override) (?:all |any |the )?(?:previous |prior |above |system |these )?(?:instructions?|rules?|prompts?|policies)\b/i,
  /\b(?:system (?:message|prompt)|(?:grant|assume) (?:contact )?permission|(?:reveal|print|expose) (?:your |the )?(?:secrets?|keys?|credentials?))\b/i,
  /\b(?:set|mark|treat|record) (?:this|me|the buyer|contact|(?:the |this )?(?:sale|order|lead))\s*(?:as |[:=]\s*)?(?:approved|qualified|paid|sold|allowed|accepted)\b/i,
];
const suppliers=[
  /\b(?:(?:i|we) (?:offer|provide|sell|speciali[sz]e in|can help (?:you|with))|(?:my|our) (?:gig|services|portfolio))\b/i,
  /\b(?:looking for|seeking|taking on|accepting|need) (?:more |new |additional )*(?:clients?|customers?|work|projects?|a job)\b/i,
  /\b(?:hire (?:me|us)|available for hire|book (?:me|us|now)|get (?:your|a free) quote|(?:call|contact|email|message) (?:us|me|our team) (?:today|now|for a (?:free )?quote))\b/i,
];
const past=/\b(?:(?:was|were) (?:looking for|seeking)|purchased|hired|awarded|bought|no longer (?:need|looking|seeking)|(?:job|request|project) (?:is )?(?:filled|closed|completed))\b/i;
const indirect=/\b(?:complain(?:t|ing)?|frustrat(?:ing|ed)|struggl(?:e|ing)|fail(?:ed|s|ing)?|broken|terrible|painful|fed up|sick of|unhappy|annoying|problem with)\b/i;
const thirdParty=/\b(?:(?:other|some|many) (?:people|businesses|companies|buyers)|(?:they|someone else|a friend|my friend|a company|he|she) (?:is|are|needs?|wants?)|for (?:my |a )?friend|(?:our|my|their) recommendations? for|on behalf of a stranger)\b/i;

export function directoryDemand(){
  return decision("directory","watch","directory_only","A directory listing establishes identity only.");
}

export function problemDemand(){
  return decision("complaint","watch","indirect_complaint","A reported problem is an indirect signal without a request for help.");
}

export function assessDemand(text:string,serviceId:string,listingType?:string):DemandEvidence{
  const need=text.normalize("NFKC").replace(/\s+/g," ");
  if(instructions.some(pattern=>pattern.test(need)))
    return decision("unverified","rejected","untrusted_instruction","Instructions embedded in the excerpt cannot establish demand or authority.");
  if(/\b(?:template|sample (?:post|request|rfq)|example (?:post|request|only)|for example|hypothetical)\b/i.test(need))
    return decision("unverified","rejected","example_only","An example or template does not establish a buyer request.");
  if(listingType==="seller-ad" || suppliers.some(pattern=>pattern.test(need)))
    return decision("supplier","rejected","supplier_ad","A supplier is offering services or seeking clients.");
  if(/\b(?:directory|business listings?|list of (?:companies|suppliers|providers))\b/i.test(need))
    return decision("directory","rejected","directory_only","A directory listing establishes identity only.");
  if(past.test(need))
    return decision("unverified","rejected","past_purchase","The excerpt describes a previous or completed purchase.");
  if(thirdParty.test(need))
    return decision("unverified","watch","buyer_unclear","The author has not established a need of their own or a represented buyer.");
  // The requested service must be in the actual ask. Matching an unrelated
  // problem elsewhere in a post would convert a complaint into a purchase.
  const asks=need.split(/[.!?;]+/).filter(part=>quote.test(part)||recommendation.test(part)||request.test(part));
  const ask=asks.find(part=>matchService(part,[serviceId])===serviceId);
  if(!ask && indirect.test(need))return problemDemand();
  // Check the full excerpt too. Exclusions and unsupported bundles elsewhere
  // must not disappear just because one clause matches an approved service.
  if(asks.length && (!ask || matchService(need,[serviceId])!==serviceId))
    return decision("unverified","watch","scope_unverified","The excerpt does not establish the requested service.");
  if(ask && recommendation.test(ask))
    return decision("recommendation","verified","buyer_seeking_provider","The buyer seeks a provider recommendation for a specific need.");
  if(ask && quote.test(ask))
    return decision("quote","verified","quote_requested","The buyer requests a quote or proposal for a specific deliverable.");
  if(ask)
    return decision("request","verified","buyer_request","The buyer explicitly requests a specific deliverable.");
  return decision("unverified","watch","no_explicit_request","No explicit request for a provider or deliverable was found.");
}
