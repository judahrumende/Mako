import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

describe("job draft rendering", () => {
  const origin = "http://127.0.0.1";
  const modulePath = fileURLToPath(new URL("../dashboard/public/job-export.js", import.meta.url));
  const stylesPath = fileURLToPath(new URL("../dashboard/public/workspace.css", import.meta.url));
  let browser: Browser;
  let page: Page;

  beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
  afterAll(async () => { await browser.close(); });

  beforeEach(async () => {
    page = await browser.newPage();
    await page.route("**/*", route => {
      if (route.request().url() === `${origin}/job-export.js`) {
        return route.fulfill({ path: modulePath, contentType: "text/javascript" });
      }
      if (route.request().url() === `${origin}/workspace.css`) {
        return route.fulfill({ path: stylesPath, contentType: "text/css" });
      }
      if (route.request().url() === `${origin}/`) {
        return route.fulfill({
          contentType: "text/html",
          headers: { "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'" },
          body: '<link rel="stylesheet" href="/workspace.css"><main class="workspace-ui" id="draft"></main>',
        });
      }
      return route.abort();
    });
    await page.goto(origin);
  });
  afterEach(async () => { await page.close(); });

  async function render(text: string) {
    await page.evaluate(`(async output => {
      const { renderJobDraft } = await import("/job-export.js");
      renderJobDraft(document.getElementById("draft"), output);
    })(${JSON.stringify(text)})`);
  }

  it("renders complete inline Markdown within headings, paragraphs and lists without interpreting fenced code", async () => {
    await render([
      "# A **heading**",
      "A *short* note with `file_name` and [a link](https://example.com/a_(b)).",
      "A second line with _italic_ and __bold__.",
      "",
      "- **First**",
      "- Just an item",
      "1. `Next`",
      "```js",
      "**literal** [not a link](https://example.com)",
      "```",
    ].join("\n"));
    const draft = page.locator("#draft");
    expect(await draft.locator("h3 strong").textContent()).toBe("heading");
    expect(await draft.locator("p").textContent()).toBe("A short note with file_name and a link.\nA second line with italic and bold.");
    expect(await draft.locator("p em").allTextContents()).toEqual(["short", "italic"]);
    expect(await draft.locator("p strong").textContent()).toBe("bold");
    expect(await draft.locator("p code").textContent()).toBe("file_name");
    expect(await draft.locator("ul li").allTextContents()).toEqual(["First", "Just an item"]);
    expect(await draft.locator("ol li code").textContent()).toBe("Next");
    expect(await draft.locator("pre").textContent()).toBe("**literal** [not a link](https://example.com)\n");
    const link = draft.locator("a");
    expect(await link.getAttribute("href")).toBe("https://example.com/a_(b)");
    expect(await link.getAttribute("target")).toBe("_blank");
    expect(await link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(await link.evaluate(node => getComputedStyle(node).textDecorationLine)).toBe("underline");
  });

  it("leaves unfinished syntax and unsafe links as text rather than inventing content or interpreting HTML", async () => {
    const unsafe = [
      "<b>raw HTML</b>",
      "[not a web link](javascript:void(0))",
      "[file](file:///tmp/file)",
      "[relative](/settings)",
      "[credentials](https://user@example.com)",
      "a_file_name",
      "**unfinished",
      "`unfinished",
      "[unfinished](https://example.com",
    ];
    await render(unsafe.join("\n"));
    const draft = page.locator("#draft");
    expect(await draft.locator("p").textContent()).toBe(unsafe.join("\n"));
    expect(await draft.locator("p *").count()).toBe(0);
    await render("**finished** [web link](http://example.com) and *partial");
    expect(await draft.locator("p").textContent()).toBe("finished web link and *partial");
    expect(await draft.locator("strong").textContent()).toBe("finished");
    expect(await draft.locator("a").getAttribute("href")).toBe("http://example.com/");
    expect(await draft.locator("em").count()).toBe(0);
  });

  it("exports the original Markdown and preserves worker proposal parsing", async () => {
    const original = "**Draft**\n\n```worker-proposal\n{\"name\":\"Worker\",\"instructions\":\"Do work.\"}\n```\n";
    await render(original);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    const download = page.waitForEvent("download");
    const result = await page.evaluate(`(async output => {
      const { copyJob, downloadJob, workerProposal } = await import("/job-export.js");
      await copyJob(output);
      downloadJob(output);
      return { copied: await navigator.clipboard.readText(), proposal: workerProposal(output) };
    })(${JSON.stringify(original)})`);
    expect(result.copied).toBe(original);
    expect(result.proposal).toEqual({ name: "Worker", instructions: "Do work." });
    const downloaded = await download;
    expect(downloaded.suggestedFilename()).toBe("archipelago-result.md");
    const path = await downloaded.path();
    if (!path) throw new Error("Missing downloaded result.");
    expect(await readFile(path, "utf8")).toBe(original);
  });

  it("displays tables and makes code copy available only after a fence closes", async () => {
    const code = "  const price = 12.5;\nA | B\n--- | ---\n";
    const text = `Item | Price\n--- | ---:\nABC-1 | $12.50\n\n\`\`\`js\n${code.trimEnd()}`;
    await render(text);
    expect(await page.getByRole("region", { name: "Result table" }).getByRole("columnheader").allTextContents())
      .toEqual(["Item", "Price"]);
    expect(await page.getByRole("cell", { name: "$12.50" }).getAttribute("data-align")).toBe("end");
    expect(await page.locator("#draft pre").textContent()).toBe(code);
    expect(await page.getByRole("button", { name: "Copy code" }).isVisible()).toBe(false);
    await render(`${text}\n\`\`\``);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await page.getByRole("button", { name: "Copy code" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  });
});
