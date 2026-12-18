import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";

const origin = process.env.LIBRARY_ORIGIN ?? "http://127.0.0.1:4384";
for (const [file, hash] of Object.entries({
  "ribbon-field/RibbonFieldBackground.tsx": "fab02cb57c44c7307afd29cd03d01141372ad90163632b9a6a77910a245a5996",
  "ribbon-field/ribbonFieldShaders.ts": "ab578acab44bbff7f3cf67f1c82b3e2e1d03689de3fcbdc23681e8b5a0a3536c",
  "threeui.css": "efe4447139f1358dd8e9be68edf6fa46cbefbd1de423a4d6c439ca61d2c8eccf",
})) {
  const source = await readFile(`design-reference/threeui/src/shaders/${file}`);
  assert.equal(createHash("sha256").update(source).digest("hex"), hash);
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { channel: "chrome" } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 740 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const canvas = page.locator("#workspace-background .ribbon-field canvas");
    const ready = () => page.waitForFunction(() => {
      const c = document.querySelector(".ribbon-field canvas");
      if (!c || c.width !== innerWidth || c.height !== innerHeight) return false;
      const gl = c.getContext("webgl");
      const program = gl?.getParameter(gl.CURRENT_PROGRAM);
      return program && gl.getUniform(program, gl.getUniformLocation(program, "time")) > 0;
    }, null, { timeout: 8000 });
    for (const route of ["/", "/workspace", "/agents", "/agents/new", "/agents/new/chief-of-staff",
      "/chief", "/jobs", "/jobs/new", "/run", "/jobs/walkthrough", "/jobs?orders=1", "/jobs/practice",
      "/jobs/sales", "/finance", "/finance?tab=checkout", "/settings", "/settings/owner-checkout",
      "/inbox", "/help", "/classic", "/sandbox-checkout"]) {
      await page.goto(origin + route);
      await ready();
      assert.equal(await canvas.count(), 1);
      assert.equal(await canvas.evaluate(c => getComputedStyle(c).pointerEvents), "none");
      console.log(engine.name(), route);
    }
    await page.goto(origin);
    await ready();
    await page.mouse.move(10, 40);
    await page.waitForFunction(() => {
      const gl = document.querySelector(".ribbon-field canvas").getContext("webgl");
      const program = gl.getParameter(gl.CURRENT_PROGRAM);
      return gl.getUniform(program, gl.getUniformLocation(program, "pointer"))[0] < .6;
    });
    await page.screenshot({path:`artifacts/design-system-verification/ribbon-${engine.name()}.png`});
    await page.evaluate(() => window.archipelagoTheme.setPreference("light"));
    await page.setViewportSize({width:390,height:844});
    await ready();
    await page.screenshot({path:`artifacts/design-system-verification/ribbon-${engine.name()}-light.png`});
    await page.getByRole("link", {name:"Set up an agent", exact:true}).click();
    await page.waitForURL(/\/agents\/new/);
    await ready();
    await page.emulateMedia({reducedMotion:"reduce"});
    await canvas.waitFor({state:"detached"});
    await page.emulateMedia({reducedMotion:"no-preference"});
    await ready();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
