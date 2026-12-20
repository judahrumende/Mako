import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { moneyPreview } from "./money-preview.mjs";

// Verify the painted SVG color, including the selected link and the bottom tools.
function contrast(selector) {
  const luminance = color => color.match(/[\d.]+/g).slice(0, 3).reduce((sum, channel, i) => {
    const v = Number(channel) / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  }, 0);
  return [...document.querySelectorAll(selector)].filter(icon => icon.getClientRects().length).map(icon => {
    let parent = icon;
    while (parent && getComputedStyle(parent).backgroundColor === "rgba(0, 0, 0, 0)") parent = parent.parentElement;
    const ink = luminance(getComputedStyle(icon).color);
    const surface = luminance(getComputedStyle(parent).backgroundColor);
    return (Math.max(ink, surface) + .05) / (Math.min(ink, surface) + .05);
  });
}

const { fixture, origin } = await moneyPreview();
try {
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, { reducedMotion: "reduce", viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(origin + "/chief?theme=light");
    await page.locator("#chief-connect").waitFor();
    await page.locator("#ws-collapse").click();
    for (const width of [1280, 1024, 700, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const trigger = width > 650 ? "#ws-expand" : "#ws-menu";
      await page.locator(trigger).waitFor();
      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
        await page.waitForSelector('html[data-theme="' + theme + '"]', { state: "attached" });
        if (width > 650) {
          await page.locator("#ws-rail-search").hover();
          const ratios = await page.evaluate(contrast, "#ws-rail svg");
          assert.ok(ratios.length >= 7 && Math.min(...ratios) >= 3, JSON.stringify({width, theme, ratios}));
        }
        if (width === 1280 || width === 390) {
          const button = width === 1280 ? "#chief-card-open" : "#chief-conversation-menu summary";
          const target = width === 1280 ? "#chief-card .chief-pane-header h2" : "#chief-new-open";
          await page.locator(button).click();
          await page.locator(target).waitFor();
          const [ratio] = await page.evaluate(contrast, target);
          assert.ok(ratio >= 4.5, JSON.stringify({ target, theme, ratio }));
          await page.locator(button).click();
        }
        const bounds = await page.locator(".chief-header").boundingBox();
        assert.ok(bounds.height < 85, JSON.stringify({width, bounds}));
        const welcome = await page.locator("#chief-welcome").boundingBox();
        const composer = await page.locator(".mp-composer").boundingBox();
        const gap = composer.y - welcome.y - welcome.height;
        assert.ok(gap >= -1 && (width < 768 || gap < 70), JSON.stringify({width, gap}));
      }
      await page.locator(trigger).click();
      await page.locator("#ws-sidebar .ws-profile-card").getByRole("link",{ name: "Settings" }).waitFor();
      if (width >= 1100) await page.locator("#ws-collapse").click();
      else await page.keyboard.press("Escape");
      await page.waitForSelector(trigger + ":focus");
    }
    await page.goto(origin + "/finance");
    const mode = ".money-modes [aria-checked=true]";
    await page.locator(mode).waitFor();
    for (const theme of ["dark", "light"]) {
      await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
      const [ratio] = await page.evaluate(contrast, mode);
      assert.ok(ratio >= 4.5, JSON.stringify({ mode, theme, ratio }));
    }
    assert.deepEqual(errors, []);
    console.log(engine.name(), "rail, compact header, composer, drawer and focus passed");
    await browser.close();
  }
} finally {
  await fixture.dispose();
}
