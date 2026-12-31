import { describe, expect, it } from "vitest";
import { tools } from "../commerce/products/tools.js";
import library from "../commerce/business-library.json" with {type:"json"};

function output(id: string, input?: string) {
  const item = tools.find(item => item.id === id)!;
  return item.build(input ?? item.example).content;
}

describe("downloadable tools", () => {
  it("covers the assigned library range in order", () => {
    expect(tools.map(item => item.id)).toEqual(library.slice(17,33).map(item => item.id));
  });

  it.each(tools)("checks replay and rejects corrupt or oversized records for $id", item => {
    const file = item.build(item.example);
    expect(item.build(item.example.replaceAll("\n","\r\n"))).toEqual(file);
    expect(item.check(item.example,file.content)).toBe(true);
    expect(item.check(item.example,file.content+"!")).toBe(false);
    expect(Buffer.byteLength(file.content)).toBeLessThanOrEqual(262144);
    for (const invalid of [" ", "x".repeat(65537), "<script>", "a\0b"]) {
      expect(() => item.build(invalid)).toThrow();
      expect(item.check(invalid,file.content)).toBe(false);
    }
  });

  it("preserves transcript references and unknowns, and protects spreadsheet cells", () => {
    const result = output("meeting-actions",'02:00|?|?|=BAD()\n01:00|＠test|2027-03-01|Read "draft"');
    expect(result.indexOf("01:00")).toBeLessThan(result.indexOf("02:00"));
    expect(result).toContain("'=BAD()");
    expect(result).toContain("'＠test");
    expect(result).toContain('Read ""draft""');
    expect(result).toContain("Confirm owner and Confirm deadline");
    expect(() => output("meeting-actions","01|M|2027-02-29|Call")).toThrow();
    expect(output("alt-text")).toContain('"decorative",""');
  });

  it("anchors answers and instructions to supplied material", () => {
    expect(output("mini-course")).toContain("Bookings open on Monday.");
    expect(output("venue-faq")).toContain("Visitor guide p. 2");
    expect(output("hobby-guide")).toContain("Step 2 · If you cannot confirm");
    expect(output("nature-hunt")).toContain("[ ] 2 · Duck");
    expect(output("tone-editor").match(/Please confirm delivery by 5 pm on Friday\./g)).toHaveLength(3);
    expect(output("release-notes")).toContain("Export a single view. (APP-52)");
    expect(output("manual-search","Model|Rev A|Tea\nA|Teapot|7")).toContain("No exact match");
  });

  it("keeps venue FAQ answers cited and holds partial or unknown questions safely", async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const supplied = [
        "Desk & staff",
        "When do doors open?|Doors open at 6 pm.|Sample visitor guide p. 2",
        "Where is the coat room?|The coat room is next to reception.|Sample visitor guide p. 4",
      ].join("\n");
      await page.setContent(output("venue-faq", supplied));

      const search = page.locator("input[type=search]");
      const exactOnly = page.locator("input[type=checkbox]");
      const visible = page.locator("tbody tr:visible");
      expect(await page.locator("main > p").textContent()).toContain("refer to Desk & staff. Never confirm availability here.");
      await search.fill("When do doors open?");
      expect(await visible.allTextContents()).toEqual(["When do doors open?Doors open at 6 pm.Sample visitor guide p. 2"]);
      await search.fill("doors");
      expect(await visible.count()).toBe(0);
      await exactOnly.uncheck();
      expect(await visible.allTextContents()).toEqual(["When do doors open?Doors open at 6 pm.Sample visitor guide p. 2"]);
      await search.fill("coat");
      expect(await visible.allTextContents()).toEqual(["Where is the coat room?The coat room is next to reception.Sample visitor guide p. 4"]);
      await search.fill("parking");
      expect(await visible.count()).toBe(0);
      expect(await page.locator("output").textContent()).toBe("No approved match. Ask staff before answering.");
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it("keeps manual-search results inside the supplied edition and holds unknown parts", () => {
    const index = "Studio 5|Rev B|P-15\nP-15|Tray|11\nP-22|Stand|13";
    const exact = output("manual-search", index).split("\n\nPARTS INDEX")[0].split("\n");
    expect(exact).toEqual([
      "Studio 5   /   Rev B",
      "Exact lookup · P-15",
      "Tray · P-15 · p. 11",
      "Confirm against the cited edition.",
    ]);

    const unknown = output("manual-search", "Studio 5|Rev B|M-99\nP-15|Tray|11\nP-22|Stand|13").split("\n\nPARTS INDEX")[0].split("\n");
    expect(unknown).toEqual([
      "Studio 5   /   Rev B",
      "Exact lookup · M-99",
      "No exact match in this index.",
    ]);
  });

  it("filters by inclusive closing dates and discloses paid listings", () => {
    const listings = output("deal-directory","2027-03-01\nB|Shop|SAVE|10%|2027-03-01|sponsored\nB|Shop|OLD|20%|2027-02-28|organic");
    expect(listings).toContain("[sponsored]");
    expect(listings).not.toContain("OLD");
    expect(output("ai-jobs","2027-03-01\nUTC|AI|Dev|West|2027-02-28|https://example.org|paid")).toContain("0 listings");
    expect(() => output("ai-jobs","2027-03-01\nUTC|AI|Dev|West|2027-03-01|javascript:alert(1)|paid")).toThrow();
  });

  it("locates all answers in the printed puzzle in both directions", () => {
    const puzzle = output("word-search");
    const grid = puzzle.split("\n").slice(2,12).map(line => line.replaceAll(" ",""));
    const answers = [...puzzle.matchAll(/([A-Z]+) · row (\d+), column (\d+) to (\d+)/g)];
    expect(answers).toHaveLength(4);
    for (const [,word,row,start,end] of answers) {
      const step = Math.sign(+end - +start);
      expect([...word].map((_,i) => grid[+row-1][+start-1+step*i]).join("")).toBe(word);
    }
  });

  it("restricts SVG substitutions to hex and integer values", () => {
    for (const id of ["apparel-mockups","botanical-art"]) {
      expect(output(id)).not.toMatch(/script|href=|onload=/i);
      expect(() => output(id,'#ABCDEF" onload="alert(1)|#ffeedd|60')).toThrow();
    }
    expect(output("apparel-mockups")).toContain('id="guide"');
    expect(output("botanical-art")).toContain("#e58cab");
  });

  it("computes delivered drops and excludes unavailable offers", () => {
    expect(output("price-watch")).toContain('"510.00","465.00","45.00","25.00","ALERT"');
    expect(output("price-watch","X|10|1|5|7|1|available")).toContain("WATCH");
    expect(output("price-watch","X|10|1|5|0|1|unavailable")).toContain("OUT OF STOCK");
  });

  it("preserves decimal quantities and rejects duplicate stock keys", () => {
    expect(output("inventory-app")).toContain('<td>3.125</td><td>5</td><td>Reorder</td>');
    expect(() => output("inventory-app","A|Pen|X|1|1\na|Pen|Y|2|1")).toThrow();
  });
});

it("filters standalone downloads offline and exports the complete inventory", async () => {
  const { chromium, webkit } = await import("playwright");
  const { mkdtemp, writeFile, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { pathToFileURL } = await import("node:url");
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  const dir = await mkdtemp(tmpdir() + "/offline-products-");
  try {
    const page = await browser.newPage({ viewport:{width:375,height:800} });
    await page.route(/^https?:/, route => route.abort());
    page.setDefaultTimeout(3000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
    async function open(id: string, input?: string) {
      const path = dir + "/" + id + ".html";
      await writeFile(path, output(id,input));
      await page.goto(pathToFileURL(path).href);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    const search = page.locator("input[type=search]");
    const toggle = page.locator("input[type=checkbox]");
    const visible = page.locator("tbody tr:visible");
    await open("venue-faq", "Desk & staff\nWhen?|Friday|Note 1\nHow?|&lt;script&gt;|Note 2");
    await search.fill("when");
    expect(await visible.count()).toBe(0);
    expect(await page.locator("output").textContent()).toContain("Ask staff");
    await toggle.uncheck();
    expect(await visible.allTextContents()).toEqual(["When?FridayNote 1"]);
    await search.fill("How?");
    expect(await visible.allTextContents()).toEqual(["How?&lt;script&gt;Note 2"]);
    await open("inventory-app","X|Wool|Blue|1|2\nY|=BAD()|Red|10|4");
    await toggle.check();
    expect(await visible.count()).toBe(1);
    await search.fill("red");
    expect(await visible.count()).toBe(0);
    await toggle.uncheck();
    expect(await visible.allTextContents()).toEqual(["Y=BAD()Red104Above threshold"]);
    const [file] = await Promise.all([page.waitForEvent("download"),page.locator("a").click()]);
    const csv = await readFile(await file.path(),"utf8");
    expect(csv).toContain("Wool");
    expect(csv).toContain("'=BAD()");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await rm(dir, {recursive:true,force:true});
  }
}, 20000);
