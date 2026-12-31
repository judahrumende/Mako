import { expect,it } from "vitest";
import { services,fulfilService,verifyService,validateServiceInput } from "../commerce/service-catalog.js";

const csvInput='\ufeffitem,note\r\n A ,"ok, ""yes"""\r\n A ,"ok, ""yes"""\r\nB,=1+2\r\nC,+1\r\nD,@sum\r\nE,-1\r\nF,＝1\r\nG,＋1\r\nH,＠sum\r\nI,－1\r\n\r\n';
const feedbackInput="rating,feedback\n4,Quick quick\n1,Dirty\n5,Quick service\n2,dirty service\n3,Neutral\n4,Quick result\n5,Service result\n1,Bad";
const webvttInput="1\n00:00:00,080 --> 00:00:02,102\nHello & welcome!\nuse x < y > z\n\n2\n00:00:02,102 --> 00:00:04,000\nNext & final";
const calendarInput='title,start,end,location\n"Meet, sync",2027-02-18T09:30:00Z,2027-02-18T10:30:00Z,Perth\nReview,2027-02-19T13:00:00Z,2027-02-19T13:45:00Z,"Level 1\nConf room"';
const sitemapInput="https://example.org/\nhttps://example.org/?a=1&b=2\nhttps://example.org/";
const markdownInput="# Design\n~~~\n# Code\n~~~\n## Process";

const examples=[
  {id:"csv-cleanup",input:csvInput,expected:{filename:"cleaned.csv",mime:"text/csv",content:
    '"item","note"\r\n"A","ok, ""yes"""\r\n"B","\'=1+2"\r\n"C","\'+1"\r\n"D","\'@sum"\r\n"E","\'-1"\r\n"F","\'＝1"\r\n"G","\'＋1"\r\n"H","\'＠sum"\r\n"I","\'－1"\r\n'},
    invalid:"item,item\nfirst,second"},
  {id:"feedback-analysis",input:feedbackInput,expected:{filename:"feedback.txt",mime:"text/plain",content:
    "Survey feedback\n\nResponses 8\nMean rating 3.13 / 5\n\n"+
    "1 stars\t2\t25.0%\n2 stars\t1\t12.5%\n3 stars\t1\t12.5%\n4 stars\t2\t25.0%\n5 stars\t2\t25.0%\n\n"+
    "Recurring words by rating\nCounts show distinct responses mentioning the word. Only repeated terms are listed.\n\n"+
    "1–2 stars\ndirty\t2\n\n3 stars\nNo repeated terms\n\n4–5 stars\nquick\t3\nresult\t2\nservice\t2\n"},
    invalid:"rating,feedback\n6,Quick"},
  {id:"webvtt",input:webvttInput,expected:{filename:"captions.vtt",mime:"text/vtt",content:
    "WEBVTT\n\n1\n00:00:00.080 --> 00:00:02.102\nHello &amp; welcome!\nuse x &lt; y &gt; z\n\n"+
    "2\n00:00:02.102 --> 00:00:04.000\nNext &amp; final\n\n"},
    invalid:"1\n00:00:02,000 --> 00:00:01,000\nBad time"},
  {id:"calendar",input:calendarInput,expected:{filename:"events.ics",mime:"text/calendar",content:[
    "BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Mako//Event calendar//EN",
    "BEGIN:VEVENT","UID:411e1416e616c17de6c29d04dae8d84d4918e2ff8070ef47db111910fa48f9b9@archip\r\n elago.invalid",
    "DTSTAMP:20270218T093000Z","DTSTART:20270218T093000Z","DTEND:20270218T103000Z",
    "SUMMARY:Meet\\, sync","LOCATION:Perth","END:VEVENT",
    "BEGIN:VEVENT","UID:327fa12b950f6a301a21bfa6e0a5a0e1e10b19f063b13dd6a8a7e33b0944f352@archip\r\n elago.invalid",
    "DTSTAMP:20270219T130000Z","DTSTART:20270219T130000Z","DTEND:20270219T134500Z",
    "SUMMARY:Review","LOCATION:Level 1\\nConf room","END:VEVENT","END:VCALENDAR",
  ].join("\r\n")+"\r\n"},invalid:"title,start,end,location\nMeet,2027-02-29T01:00:00Z,2027-02-29T02:00:00Z,Perth"},
  {id:"sitemap",input:sitemapInput,expected:{filename:"sitemap.xml",mime:"application/xml",content:
    '<?xml version="1.0" encoding="UTF-8"?>\n'+
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+
    "  <url><loc>https://example.org/</loc></url>\n"+
    "  <url><loc>https://example.org/?a=1&amp;b=2</loc></url>\n"+
    "</urlset>\n"},invalid:"https://example.org/\nhttps://other.example.org/"},
  {id:"markdown-outline",input:markdownInput,expected:{filename:"outline.txt",mime:"text/plain",content:
    "1. Design (line 1)\n  2. Process (line 5)\n"},invalid:"No headings"},
];

it("covers the local service registry exactly once and excludes unknown handlers",()=>{
  expect(services.map(service=>service.id).sort()).toEqual(examples.map(({id})=>id).sort());
  expect(()=>fulfilService("constructor","hello")).toThrow();
  expect(()=>fulfilService("not-a-service","hello")).toThrow();
});

it.each(examples)("$id returns exact independently specified bytes and rejects changed artifacts",({id,input,expected,invalid})=>{
  validateServiceInput(id,input);
  const result=fulfilService(id,input);
  expect(result).toEqual(expected);
  expect(verifyService(id,input,result)).toBe(true);
  for(const change of [{content:result.content+"!"},{mime:"text/html"},{filename:"../unexpected"}])
    expect(verifyService(id,input,{...result,...change})).toBe(false);
  expect(()=>validateServiceInput(id,invalid)).toThrow();
  expect(verifyService(id,invalid,result)).toBe(false);
});

it("deduplicates whole CSV rows and prefixes every formula-like cell",()=>{
  const content=fulfilService("csv-cleanup",csvInput).content;
  const rows=content.split("\r\n").filter(Boolean);
  expect(rows).toHaveLength(10);
  expect(rows.filter(row=>row.startsWith('"A",'))).toHaveLength(1);
  expect(rows.slice(2).map(row=>row.slice(row.indexOf(",")+1))).toEqual([
    '"\'=1+2"','"\'+1"','"\'@sum"','"\'-1"','"\'＝1"','"\'＋1"','"\'＠sum"','"\'－1"',
  ]);
});

it("derives every feedback bucket and the mean from the supplied responses",()=>{
  const content=fulfilService("feedback-analysis",feedbackInput).content;
  expect(content).toContain("Responses 8\nMean rating 3.13 / 5\n");
  expect(content.match(/^([1-5]) stars\t(\d+)\t([\d.]+)%$/gm)).toEqual([
    "1 stars\t2\t25.0%","2 stars\t1\t12.5%","3 stars\t1\t12.5%","4 stars\t2\t25.0%","5 stars\t2\t25.0%",
  ]);
  expect(content).toContain("1–2 stars\ndirty\t2\n\n3 stars\nNo repeated terms\n\n4–5 stars\nquick\t3\nresult\t2\nservice\t2\n");
});

it("preserves WebVTT cue count, ordered times, line breaks and escaped text",()=>{
  const content=fulfilService("webvtt",webvttInput).content;
  const cues=content.split("\n\n").slice(1,-1);
  expect(cues).toHaveLength(2);
  expect(cues.map(cue=>cue.split("\n")[1])).toEqual([
    "00:00:00.080 --> 00:00:02.102","00:00:02.102 --> 00:00:04.000",
  ]);
  expect(cues[0]).toContain("Hello &amp; welcome!\nuse x &lt; y &gt; z");
});

it("writes one timed calendar event per distinct row and rejects a repeated event",()=>{
  const content=fulfilService("calendar",calendarInput).content;
  expect(content.match(/^BEGIN:VEVENT$/gm)).toHaveLength(2);
  expect(content.match(/^END:VEVENT$/gm)).toHaveLength(2);
  expect(content.match(/^DTSTART:\d+T\d+Z$/gm)).toEqual(["DTSTART:20270218T093000Z","DTSTART:20270219T130000Z"]);
  expect(content.match(/^DTEND:\d+T\d+Z$/gm)).toEqual(["DTEND:20270218T103000Z","DTEND:20270219T134500Z"]);
  const duplicate="title,start,end,location\nMeet,2027-02-18T09:30:00Z,2027-02-18T10:30:00Z,Perth\n"+
    "Meet,2027-02-18T09:30:00Z,2027-02-18T10:30:00Z,Perth";
  expect(()=>fulfilService("calendar",duplicate)).toThrow();
});

it("deduplicates sitemap locations and emits the XML namespace and escaped query",()=>{
  const content=fulfilService("sitemap",sitemapInput).content;
  const locations=Array.from(content.matchAll(/<loc>(.*?)<\/loc>/g),match=>match[1]);
  expect(content.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n')).toBe(true);
  expect(locations).toEqual(["https://example.org/","https://example.org/?a=1&amp;b=2"]);
  expect(new Set(locations).size).toBe(2);
  expect(content.endsWith("</urlset>\n")).toBe(true);
});

it("keeps Markdown source line numbers and excludes headings inside fenced code",()=>{
  expect(fulfilService("markdown-outline",markdownInput).content.split("\n").filter(Boolean)).toEqual([
    "1. Design (line 1)","  2. Process (line 5)",
  ]);
});

it("rejects empty input for every service and enforces the UTF-8 byte limit exactly",()=>{
  for(const {id} of examples)
    expect(()=>fulfilService(id,"")).toThrow();
  const boundary="# x\n"+"é".repeat(32766);
  expect(Buffer.byteLength(boundary)).toBe(65536);
  expect(fulfilService("markdown-outline",boundary)).toEqual({filename:"outline.txt",mime:"text/plain",content:"1. x (line 1)\n"});
  const oversized=boundary+"a";
  expect(Buffer.byteLength(oversized)).toBe(65537);
  expect(()=>fulfilService("markdown-outline",oversized)).toThrow();
});

it("escapes calendar components and folds multibyte fields without splitting characters",()=>{
  const title="🧭".repeat(30);
  const data='title,start,end,location\n"'+title+', Start",2028-01-01T09:00:00Z,2028-01-01T11:00:00Z,"Level 1\nEND:VEVENT"';
  const result=fulfilService("calendar",data);
  expect(verifyService("calendar",data,result)).toBe(true);
  expect(result.content.replaceAll("\r\n ","")).toContain(title+"\\, Start");
  expect(result.content).toContain("LOCATION:Level 1\\nEND:VEVENT");
});

it("retains quoted newlines and rejects malformed CSV without echoing private fields",()=>{
  expect(fulfilService("csv-cleanup",'a,b\n"one\ntwo",three').content).toContain('"one\ntwo"');
  expect(()=>fulfilService("csv-cleanup","x,x\n1,2")).toThrow("unique headers");
  expect(()=>fulfilService("csv-cleanup","x,y\nsecret")).toThrow("consistent column counts");
});

it("rejects sitemap URLs with embedded credentials",()=>{
  expect(()=>fulfilService("sitemap","https://private:secret@host.example")).toThrow();
});
