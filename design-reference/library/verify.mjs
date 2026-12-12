import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.goto(new URL("index.html", import.meta.url).href);
    await page.evaluate(() => document.fonts.ready);
    // Check rendered colours independently of the generated token files.
    const reference = ["#0d0f13", "#232528", "#54cbe1", "#6298ff", "#ac91fa", "#f1a3cd", "#f6cb73"];
    const checkPalette = async () => {
      const actual = await page.locator(".ar-card:has(.ar-plot)").first().evaluate(card => {
        const elements = [document.body, card, ...card.querySelectorAll(".ar-bar:first-child .ar-part")];
        return elements.map(element => getComputedStyle(element).backgroundColor);
      });
      assert.deepEqual(actual, reference.map(hex =>
        "rgb(" + hex.slice(1).match(/../g).map(pair => parseInt(pair, 16)).join(", ") + ")"
      ));
    };
    await checkPalette();
    const count = await page.locator("article").count();
    assert.ok(count >= 31);
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 600 });
      for (const theme of ["Light", "Dark"]) {
        await button(theme).click();
        for (const category of [
          "Controls",
          "Work",
          "Data",
          "Feedback",
          "Foundations",
          "Overview",
        ]) {
          await button(category).click();
          assert.ok(await page.locator("#grid section").count());
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          );
          assert.ok(
            overflow <= 1,
            [engine.name(), theme, category, width, overflow].join(" "),
          );
        }
      }
    }
    await page.addStyleTag({ content: "html{font-size:200%}" });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    await page.reload();
    await button("7d").click();
    await page.getByText("View values").click();
    assert.equal(
      await page.locator(".ar-plot + div ~ details tbody tr").count(),
      7,
    );
    await page.getByRole("checkbox", { name: /Coral/ }).uncheck();
    await page.getByText("1 selected").waitFor();
    await page.getByPlaceholder("Message Chief of Staff").fill("<b>Hello</b>");
    await button("Send").click();
    await page
      .locator(".ar-owner")
      .filter({ hasText: "<b>Hello</b>" })
      .waitFor();
    await button("Filter jobs").click();
    await button("All jobs").click();
    await page.getByText("All jobs", { exact: true }).last().waitFor();
    await button("System").click();
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForSelector('html[data-theme="light"]');
    const search = page.getByRole("searchbox");
    await search.fill("Job timeline");
    assert.equal(await page.locator("article").count(), 1);
    const trigger = button("View code for Job timeline");
    await trigger.click();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await search.fill("");
    assert.equal(await page.locator("article").count(), count);
    if (process.env.LIBRARY_ORIGIN) {
      const codes = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            "article:not(.react-demo) .spec-heading button",
          ),
        ].map((b) => {
          b.click();
          const modal = document.querySelector("dialog[open]");
          const code = modal.querySelector("pre").textContent;
          modal.close();
          return code;
        }),
      );
      await page.route("**/library-verification.js", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: codes
            .map(
              (code, i) =>
                code.replace(
                  'import * as ui from "/workspace-library.js";',
                  i ? "{" : 'import * as ui from "/workspace-library.js";\n{',
                ) +
                '\nif(component.matches(".ar-card") && component.querySelector(".ar-plot")) document.body.prepend(component);' +
                '\nif(!(component instanceof HTMLElement))throw Error("Recipe ' +
                i +
                '");\n}',
            )
            .join("\n"),
        }),
      );
      await page.goto(process.env.LIBRARY_ORIGIN + "/workspace");
      await page.addStyleTag({ url: "/workspace-library.css" });
      await page.evaluate(async () => {
        await import("/library-verification.js");
      });
      await checkPalette();
    }
    assert.deepEqual(errors, []);
    console.log(engine.name(), count, "recipes passed");
  } finally {
    await browser.close();
  }
}
