async page => {
  const assert = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const origin = page.url().split("/").slice(0, 3).join("/");
  const load = async () => {
    await page.goto(origin);
    await page.locator("#portfolio-content:not([hidden])").waitFor();
  };
  const selectors = [".fleet-hero", ".operations-sheet", ".fleet-activity", "#agents", "#finances", "#earnings", "#profits", ".fleet-outlook", "#calendar"];
  const layout = () => page.evaluate(selectors => {
    const boxes = Object.fromEntries(selectors.map(selector => {
      const element = document.querySelector(selector);
      const { x, y, width, bottom } = element.getBoundingClientRect();
      return [selector, { x, y, width, bottom, background: getComputedStyle(element).backgroundColor }];
    }));
    return { boxes, width: document.documentElement.scrollWidth, viewport: innerWidth };
  }, selectors);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await load();
  const desktop = await layout();
  const boxes = desktop.boxes;
  assert(boxes[".fleet-hero"].background === "rgba(0, 0, 0, 0)", "The office should sit directly on the sky");
  assert(boxes[".fleet-hero"].bottom <= boxes[".operations-sheet"].y, "The operations sheet must start at the foot of the office");
  assert(boxes[".fleet-activity"].width === boxes["#agents"].width, "Fleet radar and directory must use the full sheet");
  assert(boxes[".fleet-activity"].bottom <= boxes["#agents"].y && boxes["#agents"].bottom <= boxes["#finances"].y,
    "Fleet radar, directory, and finances must follow their reading order");
  assert(boxes["#earnings"].x < boxes["#calendar"].x && Math.abs(boxes["#earnings"].y - boxes["#calendar"].y) < 2,
    "Wide layouts must place the calendar beside the finance summary");
  for (const selector of [".operations-sheet", ".fleet-activity", "#agents", "#earnings", "#profits", ".fleet-outlook", "#calendar"]) {
    assert(boxes[selector].background === "rgb(248, 246, 239)", `${selector} should use opaque paper`);
  }

  for (const width of [900, 600, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const current = await layout();
    assert(current.width <= current.viewport, `The ${width}px layout must fit without horizontal scrolling`);
    const radarColumns = await page.locator(".fleet-readings").evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length);
    assert(radarColumns === (width <= 600 ? 2 : 4), `The ${width}px radar must use the expected column count`);
    if (width <= 600) {
      assert(current.boxes[".fleet-outlook"].bottom <= current.boxes["#calendar"].y, "Compact layouts must stack the calendar below Outlook");
    }
  }

  const month = await page.locator("#finance-month").textContent();
  await page.locator("#finance-next").click();
  assert(await page.locator("#finance-month").textContent() !== month, "Next month must update the calendar");
  await page.locator("#finance-prev").click();
  assert(await page.locator("#finance-month").textContent() === month, "Previous month must restore the calendar");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  return "Home layout checks passed at desktop, tablet, and phone widths. The sky stays open, the sheet uses opaque paper, and calendar navigation works.";
}
