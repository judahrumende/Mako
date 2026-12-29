import { expect,it } from "vitest";
import { services,fulfilService,verifyService,validateServiceInput } from "../commerce/service-catalog.js";

const examples=[
  ["csv-cleanup",'\ufeffitem,note\r\n A ,"ok, ""yes"""\r\n A ,"ok, ""yes"""\r\nB,=1+2\r\n\r\n','"item","note"\r\n"A","ok, ""yes"""\r\n"B","\'=1+2"\r\n','A,B\n"open,B'],
  ["feedback-analysis","rating,feedback\n4,Quick quick\n1,Dirty\n5,Quick service","quick\t2","rating,feedback\n6,Quick"],
  ["webvtt","1\n00:00:00,080 --> 00:00:02,102\nHello & welcome!","WEBVTT\n\n1\n00:00:00.080 --> 00:00:02.102\nHello &amp; welcome!\n\n","1\n00:00:02,000 --> 00:00:01,000\nBad time"],
  ["calendar","title,start,end,location\nMeet,2027-02-18T09:30:00Z,2027-02-18T10:30:00Z,Perth","DTSTART:20270218T093000Z\r\nDTEND:20270218T103000Z","title,start,end,location\nMeet,2027-02-29T01:00:00Z,2027-02-29T02:00:00Z,Perth"],
  ["sitemap","https://example.org/\nhttps://example.org/?a=1&b=2\nhttps://example.org/","<loc>https://example.org/?a=1&amp;b=2</loc>","https://example.org/\nhttps://other.example.org/"],
  ["markdown-outline","# Design\n~~~\n# Code\n~~~\n## Process","1. Design (line 1)\n  2. Process (line 5)\n","No headings"],
];

it("covers the service registry exactly once and excludes unknown handlers",()=>{
  expect(services.map(s=>s.id).sort()).toEqual(examples.map(([id])=>id).sort());
  expect(()=>fulfilService("constructor","hello")).toThrow("Unsupported");
  expect(()=>fulfilService("markdown-outline","# "+"💡".repeat(17000))).toThrow("64 KiB");
});

it.each(examples)("%s validates input and verifies artifact bytes, type and name",(id,input,expected,invalid)=>{
  validateServiceInput(id,input);
  const result=fulfilService(id,input);
  expect(result.content).toContain(expected);
  expect(verifyService(id,input,result)).toBe(true);
  for(const change of [{content:result.content+"!"},{mime:"text/html"},{filename:"../unexpected"}]){
    expect(verifyService(id,input,{...result,...change})).toBe(false);
  }
  expect(()=>validateServiceInput(id,invalid)).toThrow();
  expect(verifyService(id,invalid,result)).toBe(false);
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
  expect(()=>fulfilService("sitemap","https://private:secret@host.example")).toThrow();
});

it("enforces the CSV cleanup offer's 1,000 data-row limit at the normal service boundary",()=>{
  const input=(count:number)=>"sku,price\n"+Array.from({length:count},(_,i)=>`SKU-${i},10`).join("\n");
  const accepted=input(1000);
  expect(verifyService("csv-cleanup",accepted,fulfilService("csv-cleanup",accepted))).toBe(true);
  expect(()=>fulfilService("csv-cleanup",input(1001))).toThrow("1,000 data rows");
});
