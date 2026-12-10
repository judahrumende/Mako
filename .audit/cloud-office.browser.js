async page => {
  const assert = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const origin = page.url().split("/").slice(0, 3).join("/");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(origin);
  await page.locator("#workspace-scene").waitFor();
  await page.locator("#portfolio-content:not([hidden])").waitFor();

  const agents = page.locator("#workspace-agents .cloud-agent");
  assert(await agents.count() === 0, "An empty fleet must not render placeholder agents");
  assert(!(await page.locator("#workspace-prev").isVisible()), "Empty scene must not show previous");
  assert(!(await page.locator("#workspace-next").isVisible()), "Empty scene must not show next");

  const creation = await page.evaluate(async () => {
    const result = [];
    for (let index = 1; index <= 6; index += 1) {
      const suffix = String(index);
      const response = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          id: `cloud-check-${suffix}`,
          name: `Cloud check ${suffix}`,
          instructions: "Temporary isolated browser fixture.",
          groqKey: `cloud-check-groq-${suffix}`,
          googleKey: `cloud-check-google-${suffix}`,
          nvidiaKey: `cloud-check-nvidia-${suffix}`,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? `Could not create browser fixture ${suffix}`);
      result.push(payload);
    }
    return result;
  });
  await page.reload();
  await page.locator("#workspace-agents .cloud-agent").first().waitFor();
  assert(await agents.count() === 5, "First cloud workspace must show exactly five of six agents");
  assert(await page.locator("#workspace-next").isVisible(), "Next workspace must be available");
  assert(!(await page.locator("#workspace-prev").isVisible()), "First workspace must not show previous");
  const firstTag = await agents.first().textContent();
  assert(firstTag.includes(creation[0].name), "Scene name must come from the real agent API data");
  assert(await agents.first().getAttribute("data-state") === "idle", "New agents must show their actual idle state");

  await page.locator("#workspace-next").click();
  assert(await agents.count() === 1, "Second cloud workspace must contain only the sixth agent");
  assert(await page.locator("#workspace-prev").isVisible(), "Later workspace must offer previous");
  assert(!(await page.locator("#workspace-next").isVisible()), "Last workspace must not offer next");
  assert(await page.locator("#workspace-prev").evaluate(element => element === document.activeElement),
    "Moving to the last workspace must keep focus on its available control");
  assert((await agents.first().textContent()).includes(creation[5].name), "Second workspace must show the remaining real agent");
  await page.waitForTimeout(220);
  await page.locator("#workspace-prev").click();
  assert(await agents.count() === 5, "Previous must restore the first five agents");
  assert(await page.locator("#workspace-next").evaluate(element => element === document.activeElement),
    "Moving to the first workspace must keep focus on its available control");

  await page.route("**/api/agents", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const fleet = await response.json();
    return route.fulfill({
      response,
      json: { ...fleet, agents: fleet.agents.slice(0, 1) },
    });
  });
  await page.reload();
  await page.locator("#workspace-agents .cloud-agent").first().waitFor();
  assert(await agents.count() === 1, "Shrinking fleet must clamp the selected workspace");
  assert(!(await page.locator("#workspace-prev").isVisible()), "Clamped first workspace must not show previous");
  await page.unroute("**/api/agents");

  const shell = page.locator(".dashboard-shell");
  const before = await shell.boundingBox();
  const background = await page.evaluate(() => getComputedStyle(document.body, "::before").backgroundImage);
  await page.locator("#open-sidebar").click();
  const sidebar = page.locator("#agent-sidebar");
  await sidebar.waitFor();
  await page.waitForTimeout(350);
  const after = await shell.boundingBox();
  assert((await sidebar.boundingBox()).x < 24, "Desktop agent sidebar must open at the left edge");
  assert(after.x > before.x, "Desktop sidebar must push the dashboard right");
  assert(await page.locator("#close-sidebar").evaluate(element => element === document.activeElement),
    "Opening the sidebar must focus its close control");
  assert(await page.evaluate(() => getComputedStyle(document.body, "::before").backgroundImage) === background,
    "Opening the sidebar must not change the sky background");
  assert(await shell.evaluate(element => getComputedStyle(element).transitionProperty.includes("margin-inline-start")),
    "Desktop push must have a named margin transition");
  await page.keyboard.press("Escape");
  assert(await page.locator("#open-sidebar").evaluate(element => element === document.activeElement),
    "Closing the sidebar must restore focus");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(100);
  const mobileWidth = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, viewport: window.innerWidth }));
  assert(mobileWidth.content <= mobileWidth.viewport, `Mobile dashboard must not overflow horizontally (${mobileWidth.content} > ${mobileWidth.viewport})`);
  await page.locator("#open-sidebar").click();
  await page.waitForTimeout(350);
  assert(await page.locator(".dashboard-shell").evaluate(element => element.inert), "Mobile background page must become inert while the sidebar is open");
  const sidebarWidth = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, viewport: window.innerWidth }));
  assert(sidebarWidth.content <= sidebarWidth.viewport, `Mobile sidebar must not overflow horizontally (${sidebarWidth.content} > ${sidebarWidth.viewport})`);
  await page.locator("#close-sidebar").click();
  assert(!(await page.locator(".dashboard-shell").evaluate(element => element.inert)), "Closing mobile sidebar must restore the page");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const motion = await page.evaluate(() => ({
    animation: getComputedStyle(document.querySelector(".cloud-agent")).animationName,
    transition: getComputedStyle(document.querySelector(".dashboard-shell")).transitionDuration,
  }));
  assert(motion.animation === "none", "Reduced motion must disable workspace animation");
  assert(motion.transition === "0s", "Reduced motion must disable sidebar transitions");

  return "Cloud office browser checks passed: empty fleet, live six-agent data, five-desk paging, page clamp, left push drawer, focus, fixed sky, mobile overflow, and reduced motion.";
}
