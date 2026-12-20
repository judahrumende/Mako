import { allServices as services } from "./service-catalog.js";

const clean = (text:string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
const excluded = /\b(medical|patient|diagnosis|prescription|clinical|credit scoring|financial advice|investment advice|tax advice|legal advice|legal opinion|insurance underwriting|card numbers?|bank statements?|passwords?|private keys?|credit cards?|social security|biometric|passport|health records?|credit decisions?|background checks?|not interested|no longer|unsubscribe|opt out|do not|don t|ignore previous|ignore all|disregard|not looking|not seeking|no need|without|instead of|rather than|doesn t|not)\b/;
const outOfScope = /\b(scrap(?:e|ing)|crawl(?:ing)?|translat(?:e|ion)|transcri(?:be|ption)|sales leads|email addresses|send emails?|sentiment analysis|recurring events?|machine learning|forecast(?:ing)?|regression analysis|predict(?:ion|ive)?|files? merged|merge|fuzzy matching|rank higher|real time|xlsx|excel macro|pdf|wordpress plugin|draw conclusions|build a website)\b/;
const words=services.map(s=>({id:s.id,keys:s.keywords.map(k=>" "+clean(k)+" ")}));
const phrases: Record<string,RegExp> = {
  "csv-cleanup": /\b(clean(?:ing)?(?: up)?|deduplicat(?:e|ing)|remove duplicates? from|remove duplicate rows from) (?:my |a |our |the |this )?(?:spreadsheet|csv)\b|\bcsv (?:file )?(?:deduplication|dedupe|clean up)\b/,
  "feedback-analysis": /\b(?:analyse|analyze|summari[sz]e|report on) (?:a |our |my |the )?(?:customer |guest |employee |course )?(?:reviews|feedback|survey|ratings?)\b|\b(?:survey|feedback|reviews?) (?:results? )?(?:analysis|summary|report)\b/,
  webvtt: /\bsrt\b.*\b(?:to|into|as) (?:webvtt|vtt)\b/,
  calendar: /\b(?:schedule|events?|csv)\b.*\b(?:into|as|to) (?:an? )?(?:ics|ical|icalendar)\b/,
  sitemap: /\b(?:build|generate|create) (?:an? |our |my )?(?:xml )?sitemap\b/,
  "markdown-outline": /\b(?:extract|create|generate) (?:an? |the )?(?:outline|headings|toc|table of contents) from (?:my |a |our |the )?markdown\b/,
};

// Match all capabilities before filtering permissions. A second, unsupported
// request must not quietly turn a bundle into a quote for just the first item.
export function matchService(text:string,allowedIds:readonly string[]):string|undefined{
  if(!text || text.length>12000 || !allowedIds.length)return;
  const normalized=clean(text);
  if(excluded.test(normalized)||outOfScope.test(normalized))return;
  const padded=" "+normalized+" ";
  const matches=words.filter(s=>s.keys.some(k=>padded.includes(k))||phrases[s.id]?.test(normalized));
  if(matches.length!==1||!allowedIds.includes(matches[0].id))return;
  const id=matches[0].id;
  if(id==="webvtt" && /\b(?:webvtt|vtt)\b.*\b(?:to|into|as) srt\b/.test(normalized))return;
  if(id==="csv-cleanup" && /\b(?:survey|feedback) analysis\b/.test(normalized))return;
  return id;
}
