import {products} from "./products/index.js";
export function serviceInput(id:string) {
  const examples:Record<string,string>={
    "csv-cleanup":"sku,price\nA,10\nA,10\nB,20",
    "feedback-analysis":"rating,feedback\n5,Helpful service\n2,Slow service",
    webvtt:"1\n00:00:01,000 --> 00:00:02,000\nExample",
    calendar:"title,start,end,location\nMeeting,2027-04-01T09:30:00Z,2027-04-01T10:00:00Z,Room",
    sitemap:"https://example.org/one\nhttps://example.org/two",
    "markdown-outline":"# Overview\n## Details",
  };
  // Extended products provide their own validated examples.
  return products.get(id)?.example ?? examples[id] ?? (()=>{throw Error("No verified example is available.");})();
}

