import { expect, it } from "vitest";
import { media } from "../commerce/products/media.js";

const render = (id: string, input: string) => media.find(p=>p.id===id)!.build(input).content;

it.each(media)("builds bounded, reproducible $id files and rejects changed contents", p=>{
  const result=p.build(p.example);
  expect(p.build(p.example)).toEqual(result);
  expect(Buffer.byteLength(result.content)).toBeLessThanOrEqual(262144);
  expect(p.check(p.example,result.content)).toBe(true);
  expect(p.check(p.example,result.content+"!")).toBe(false);
  for (const bad of ["  ", "x".repeat(12001), "<script>alert(1)</script>", "\u0000"]) {
    expect(()=>p.build(bad)).toThrow();
    expect(p.check(bad,result.content)).toBe(false);
  }
  if(result.mime==="image/svg+xml"){
    expect(result.content).toMatch(/^<svg .*<\/svg>\n$/s);
    expect(result.content).not.toMatch(/href|onload|script|foreignObject|undefined|NaN/i);
  }
});

it("retains ingredient attribution and quantities across recipes",()=>{
  const output=render("recipe-box","Pie | Lunch | AJ | 1 cup rice | Cook\nSoup | Dinner | Li | 2 eggs, 3 cups rice | Simmer");
  expect(output).toContain("[ ] 1 cup rice (Pie)\n[ ] 2 eggs (Soup)\n[ ] 3 cups rice (Soup)");
  expect(output).toContain("From Li");
});

it("checks links, dates and matching before publishing comparisons",()=>{
  const row="USB-C\nDesk | USB | 2026-02-01 | https://example.org | affiliate";
  expect(render("affiliate-guide",row)).toContain("DIFFERENT");
  expect(()=>render("affiliate-guide",row.replace("02-01","02-30"))).toThrow();
  expect(()=>render("affiliate-guide",row.replace("https:","javascript:"))).toThrow();
});

it("discloses affiliate links and limits comparisons to supplied specifications",()=>{
  const output=render("affiliate-guide",[
    "USB-C",
    "Orbit | USB-C | 2026-03-01 | https://example.org/orbit | affiliate",
    "Desk | USB-A | 2026-03-02 | https://example.org/desk | direct",
  ].join("\n"));
  expect(output).toContain("Connector needed — USB-C");
  expect(output).toContain("Affiliate links may earn the publisher a commission.");
  expect(output).toContain("Based on supplied specifications only. No hands-on testing.");
  expect(output).toContain("Check power, data protocol and device generation before purchase.");
  expect(output).toContain("1 MATCH | Orbit | USB-C | 2026-03-01\naffiliate · https://example.org/orbit");
  expect(output).toContain("2 DIFFERENT | Desk | USB-A | 2026-03-02\ndirect · https://example.org/desk");
  expect(output).not.toContain("verified purchase");
  expect(output).not.toContain("available now");
});

it("converts whole words and preserves case",()=>{
  expect(render("ebook-localisation","Color COLOR multicolor")).toContain("Colour COLOUR multicolor");
});

it("scores four full bars in each of three cues",()=>{
  const lines=render("soundtracks","100").split("\n").filter(line=>line.startsWith("|:"));
  expect(lines).toHaveLength(3);
  for(const line of lines){
    const bars=line.slice(2,-2).split("|");
    expect(bars).toHaveLength(4);
    for(const bar of bars){
      expect([...bar.matchAll(/[A-Ga-g],?(\d)?/g)].reduce((sum,m)=>sum+Number(m[1]??1),0)).toBe(8);
    }
  }
  expect(()=>render("soundtracks","161")).toThrow();
});

it("prints forty scenes plus the personalised cover and title",()=>{
  const book=render("colouring","Sally");
  expect(book.match(/<section>/g)).toHaveLength(42);
  expect(new Set(book.match(/<h2>.+?<\/h2>/g)).size).toBe(40);
  expect(book).toContain("A colouring book for Sally");
  expect(book).not.toMatch(/<script|<iframe|onload=|src=/i);
});

it("animates three pet scenes only when motion is permitted",()=>{
  const svg=render("pet-shorts","Bob");
  expect(svg).toContain("@media(prefers-reduced-motion:no-preference)");
  expect(svg.match(/class="frame2"/g)).toHaveLength(3);
  expect(svg).toContain("Bob spots a seed.");
  for(const action of ["grow","throwBall","setSun"])expect(svg).toContain("@keyframes "+action);
});
