import {products,productServices} from "./products/index.js";
import { createHash } from "node:crypto";

export type Service = {
  id: string;
  name: string;
  scope: string;
  inputGuide: string;
  priceCents: number;
  minutes: number;
  keywords: readonly string[];
};

export const MAX_SERVICE_INPUT_BYTES=65536;
export const MAX_SERVICE_OUTPUT_BYTES=262144;

// Proposed fixed quotes and effort estimates, never observations of market demand.
export const services: readonly Service[] = [
  {
    id: "csv-cleanup", name: "CSV cleanup", priceCents: 4900, minutes: 20,
    scope: "Trim field edges, remove empty rows and exact duplicate rows, and escape formula-like cells in one CSV.",
    inputGuide: "Comma-separated text with unique headers and at least one data row.",
    keywords: ["csv cleanup", "csv cleaning", "clean csv", "clean up csv", "deduplicate csv", "spreadsheet cleanup", "remove duplicate rows"],
  },
  {
    id: "feedback-analysis", name: "Survey feedback analysis", priceCents: 7900, minutes: 35,
    scope: "Summarise 1–5 ratings, their distribution and recurring words by rating group in a text report.",
    inputGuide: "CSV with headers rating,feedback and one anonymised response per row.",
    keywords: ["feedback analysis", "survey analysis", "analyse survey", "analyze survey", "survey feedback", "customer feedback report", "analyse reviews"],
  },
  {
    id: "webvtt", name: "Subtitle conversion", priceCents: 3900, minutes: 15,
    scope: "Convert numbered plain-text SRT captions to WebVTT, preserving cue timing and line breaks.",
    inputGuide: "Numbered SRT cues with HH:MM:SS,mmm --> HH:MM:SS,mmm timing and blank lines between cues.",
    keywords: ["srt to vtt", "srt to webvtt", "webvtt conversion", "convert subtitles", "convert srt", "subtitle conversion"],
  },
  {
    id: "calendar", name: "Event calendar", priceCents: 5900, minutes: 25,
    scope: "Convert a schedule of one-time events to one importable iCalendar file with locations and UTC times.",
    inputGuide: "CSV with headers title,start,end,location. Use UTC dates such as 2027-04-01T09:30:00Z.",
    keywords: ["csv to ics", "csv to ical", "schedule to ics", "icalendar conversion", "calendar import file", "event calendar conversion"],
  },
  {
    id: "sitemap", name: "XML sitemap", priceCents: 4900, minutes: 20,
    scope: "Generate a deduplicated XML sitemap from supplied public page addresses. No crawling or availability check.",
    inputGuide: "One HTTPS URL per line on a single host, without credentials or fragments.",
    keywords: ["xml sitemap", "sitemap generation", "generate sitemap", "create sitemap", "build sitemap"],
  },
  {
    id: "markdown-outline", name: "Markdown outline", priceCents: 2900, minutes: 10,
    scope: "Extract a numbered plain-text outline of Markdown hash headings with source line references, excluding fenced code.",
    inputGuide: "Markdown with headings starting at column one, such as # Overview and ## Details.",
    keywords: ["markdown outline", "markdown table of contents", "extract markdown headings", "markdown toc"],
  },
];

// Preserve the original catalogue as an independently versioned set.
export const allServices:readonly Service[]=[...services,...productServices];

type Delivery = { filename: string; content: string; mime: string };
function requireValid(value: unknown, message = "Input does not match the service specification."): asserts value {
  if (!value) throw Error(message);
}
function csv(source: string, headers?: string[]) {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false, ended = false;
  for (const c of source + "\n") {
    if (quoted) {
      if (c === '"') { quoted = false; ended = true; }
      else field += c;
    } else if (c === '"') {
      requireValid(!field || ended, "Unexpected CSV quote.");
      if (ended) field += '"';
      quoted = true;
      ended = false;
    } else if (c === "," || c === "\n") {
      row.push(field.trim());
      field = "";
      ended = false;
      if (c === "\n") {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else {
      requireValid(!ended, "Unexpected text after a quoted field.");
      field += c;
    }
  }
  requireValid(!quoted && rows.length > 1, "Provide a complete CSV with header and data rows.");
  const names = rows[0].map(s => s.toLowerCase());
  requireValid(names.every(Boolean) && new Set(names).size === names.length &&
    rows.every(r => r.length === names.length), "Use unique headers and consistent column counts.");
  if (headers) requireValid(JSON.stringify(names) === JSON.stringify(headers), "Expected headers " + headers.join(",") + ".");
  return rows;
}

function cleanCsv(source: string): Delivery {
  const [header, ...rows] = csv(source);
  const quote = (cell: string) => {
    const safe = /^['=+@\-＝＋＠－]/u.test(cell) ? "'" + cell : cell;
    return '"' + safe.replaceAll('"','""') + '"';
  };
  const encode = (row: string[]) => row.map(quote).join(",");
  const lines = [encode(header), ...new Set(rows.map(encode))];
  return {filename:"cleaned.csv", mime:"text/csv", content:lines.join("\r\n")+"\r\n"};
}

function feedback(source: string): Delivery {
  const rows = csv(source, ["rating","feedback"]).slice(1);
  const counts = [0,0,0,0,0];
  const groups = [new Map<string,number>(), new Map<string,number>(), new Map<string,number>()];
  const stop = new Set("and are but for from have our that the this was were with you your not".split(" "));
  let sum = 0;
  for (const [rating,text] of rows) {
    requireValid(/^[1-5]$/.test(rating) && text, "Each response needs an integer rating from 1 to 5 and feedback.");
    const n = Number(rating);
    sum += n;
    counts[n-1]++;
    const group = groups[n<3 ? 0 : n===3 ? 1 : 2];
    for (const word of new Set(text.toLowerCase().match(/\p{L}+/gu))) {
      if (word.length >= 3 && word.length <= 40 && !stop.has(word)) group.set(word,(group.get(word)??0)+1);
    }
  }
  const lines = ["Survey feedback", "", "Responses "+rows.length, "Mean rating "+(sum/rows.length).toFixed(2)+" / 5", "",
    ...counts.map((count,i)=>[i+1+" stars",count,(100*count/rows.length).toFixed(1)+"%"].join("\t")),
    "", "Recurring words by rating", "Counts show distinct responses mentioning the word. Only repeated terms are listed."];
  groups.forEach((group,i)=>{
    const frequent = [...group].filter(([,n])=>n>=2).sort(([a,x],[b,y])=>y-x || (a<b?-1:1)).slice(0,10);
    lines.push("",["1–2 stars","3 stars","4–5 stars"][i],
      ...(frequent.length ? frequent.map(([word,count])=>word+"\t"+count) : ["No repeated terms"]));
  });
  return {filename:"feedback.txt",mime:"text/plain",content:lines.join("\n")+"\n"};
}

const escapeText = (s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
function webvtt(source:string):Delivery {
  let last = "";
  const cues = source.trim().split(/\n(?:[ \t]*\n)+/).map(block=>{
    const [id,timing,...lines] = block.split("\n");
    const times = /^(\d\d:[0-5]\d:[0-5]\d,\d{3}) --> (\d\d:[0-5]\d:[0-5]\d,\d{3})$/.exec(timing);
    requireValid(/^\d+$/.test(id) && times && times[1]>=last && times[2]>times[1] &&
      lines.length && lines.every(line=>line.trim() && !/<\/?[a-z][^>]*>/i.test(line)), "Expected ordered plain-text SRT captions and positive durations.");
    last=times[1];
    return [id,timing.replaceAll(",","."),...lines.map(escapeText)].join("\n");
  });
  return {filename:"captions.vtt",mime:"text/vtt",content:"WEBVTT\n\n"+cues.join("\n\n")+"\n\n"};
}

function utc(value:string){
  requireValid(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString()===value.slice(0,-1)+".000Z", "Expected a valid UTC date and time.");
  return value.replace(/[-:]/g,"");
}
function fold(line:string) {
  const chunks:string[]=[];
  let chunk="", bytes=0;
  for(const c of line){
    const width=Buffer.byteLength(c);
    if(bytes+width>75){ chunks.push(chunk); chunk=" "; bytes=1; }
    chunk+=c;
    bytes+=width;
  }
  chunks.push(chunk);
  return chunks.join("\r\n");
}
function calendar(source:string):Delivery {
  const rows=csv(source,["title","start","end","location"]).slice(1);
  const seen=new Set<string>();
  const escape=(s:string)=>s.replace(/[,;\\]/g,c=>"\\"+c).replaceAll("\n","\\n");
  const lines=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Mako//Event calendar//EN"];
  for(const row of rows){
    const [title,from,to,location]=row;
    const start=utc(from),end=utc(to);
    const uid=createHash("sha256").update(JSON.stringify(row)).digest("hex");
    requireValid(title && end>start && !seen.has(uid),"Provide distinct titled events ending after they start.");
    seen.add(uid);
    lines.push("BEGIN:VEVENT","UID:"+uid+"@archipelago.invalid","DTSTAMP:"+start,
      "DTSTART:"+start,"DTEND:"+end,"SUMMARY:"+escape(title),"LOCATION:"+escape(location),"END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return {filename:"events.ics",mime:"text/calendar",content:lines.map(fold).join("\r\n")+"\r\n"};
}

function sitemap(source:string):Delivery {
  const urls = new Set<string>();
  let host="";
  for(const line of source.split("\n").map(s=>s.trim()).filter(Boolean)){
    requireValid(/^https:\/\/[^/\s@]+(?:\/[^\s]*)?$/i.test(line) && !/[#\\]/.test(line) && URL.canParse(line), "Expected HTTPS page URLs.");
    const url=new URL(line);
    host ||= url.host;
    requireValid(!url.username && !url.password && url.host===host && url.href.length<2048, "Expected one HTTPS host without credentials.");
    urls.add(url.href);
  }
  const lines=['<?xml version="1.0" encoding="UTF-8"?>','<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...Array.from(urls,url=>"  <url><loc>"+escapeText(url).replaceAll("'","&apos;").replaceAll('"',"&quot;")+"</loc></url>"),"</urlset>"];
  return {filename:"sitemap.xml",mime:"application/xml",content:lines.join("\n")+"\n"};
}

function outline(source:string):Delivery{
  const headings:string[]=[];
  let fence="";
  source.split("\n").forEach((line,i)=>{
    const marker=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if(fence){
      if(marker && marker[0]===fence[0] && marker.length>=fence.length && line.trim()===marker)fence="";
      return;
    }
    if(marker){fence=marker;return;}
    const match=/^(#{1,6})[ \t]+(.+)$/.exec(line);
    if(!match)return;
    const title=match[2].trimEnd().replace(/[ \t]+#+[ \t]*$/,"").trim();
    if(title)headings.push("  ".repeat(match[1].length-1)+(headings.length+1)+". "+title+" (line "+(i+1)+")");
  });
  requireValid(headings.length && !fence,"Expected Markdown headings and closed code fences.");
  return {filename:"outline.txt",mime:"text/plain",content:headings.join("\n")+"\n"};
}

const handlers=new Map<string,(source:string)=>Delivery>([
  ["csv-cleanup",cleanCsv],["feedback-analysis",feedback],["webvtt",webvtt],
  ["calendar",calendar],["sitemap",sitemap],["markdown-outline",outline],
]);

function sourceText(input:string) {
  requireValid(typeof input==="string" && Buffer.byteLength(input)<=MAX_SERVICE_INPUT_BYTES && input.trim() &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u.test(input),
    "Provide non-empty UTF-8 text up to 64 KiB without control characters.");
  return input.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
}
export function fulfilService(serviceId:string,input:string):Delivery {
  const handler=handlers.get(serviceId)??products.get(serviceId)?.build;
  requireValid(handler,"Unsupported service.");
  const delivery=handler(sourceText(input));
  requireValid(Buffer.byteLength(delivery.content)<=MAX_SERVICE_OUTPUT_BYTES,"Output exceeds 256 KiB. Use a smaller input.");
  requireValid(/^[a-z0-9.-]+$/i.test(delivery.filename) && /^[a-z]+\/[a-z0-9.+-]+$/i.test(delivery.mime) && delivery.content.trim(),"Invalid artifact.");
  return delivery;
}
export function validateServiceInput(serviceId:string,input:string):void {
  const result=fulfilService(serviceId,input);
  requireValid(verifyService(serviceId,input,result),"The service could not verify this input.");
}

// Verify format-specific invariants as well as comparing every output byte.
// Never use user-submitted metadata to select a filename or content type.
export function verifyService(serviceId:string,input:string,output:Delivery):boolean {
  try{
    const expected=fulfilService(serviceId,input);
    const {filename,mime,content}=output;
    if(filename!==expected.filename || mime!==expected.mime || content!==expected.content)return false;
    const source=sourceText(input);
    switch(serviceId){
      case "csv-cleanup": {
        const [header,...data]=csv(content.replaceAll("\r\n","\n"));
        return data.length>0 && new Set(data.map(row=>JSON.stringify(row))).size===data.length &&
          [header,...data].every(row=>row.every(cell=>!/^[=+@\-＝＋＠－]/.test(cell)));
      }
      case "feedback-analysis": {
        const rows=csv(source,["rating","feedback"]).slice(1);
        const counts=[0,0,0,0,0];
        let sum=0;
        for(const [rating] of rows){
          if(!/^[1-5]$/.test(rating))return false;
          const value=Number(rating);
          counts[value-1]++;
          sum+=value;
        }
        const totals=Array.from(content.matchAll(/^([1-5]) stars\t(\d+)\t([\d.]+)%$/gm),match=>({
          rating:Number(match[1]),count:Number(match[2]),percentage:match[3],
        }));
        const mean=/^Mean rating (\d+\.\d{2}) \/ 5$/m.exec(content)?.[1];
        return totals.length===5 && totals.every((total,index)=>total.rating===index+1 && total.count===counts[index] &&
          total.percentage===(100*counts[index]/rows.length).toFixed(1)) && mean===(sum/rows.length).toFixed(2);
      }
      case "webvtt":
        return content.startsWith("WEBVTT\n\n") && content.trim().split("\n\n").length===source.trim().split(/\n(?:[ \t]*\n)+/).length+1;
      case "calendar": {
        const lines=content.split("\r\n");
        const count=csv(source).length-1;
        return lines.every(line=>Buffer.byteLength(line)<=75) &&
          lines.filter(line=>line==="BEGIN:VEVENT").length===count && lines.filter(line=>line==="END:VEVENT").length===count;
      }
      case "sitemap":
        return content.endsWith("</urlset>\n") && (content.match(/<loc>/g)?.length??0)>0 &&
          !/&(?!amp;|lt;|gt;|apos;|quot;)/.test(content);
      case "markdown-outline": {
        const lines=source.split("\n");
        return content.trimEnd().split("\n").every(line=>{
          const index=Number(/\(line (\d+)\)$/.exec(line)?.[1])-1;
          return lines[index]?.startsWith("#");
        });
      }
      default:return products.get(serviceId)?.check(source,content)===true;
    }
  }catch{return false;}
}
