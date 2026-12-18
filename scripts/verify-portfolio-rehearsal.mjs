import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { moneyPreview } from "./money-preview.mjs";

delete process.env.ARCHIPELAGO_PAY_STRIPE_SECRET;
const { origin, fixture } = await moneyPreview();
async function wallet() {
  const response = await fetch(origin + "/api/pay-wallet");
  assert.equal(response.status, 200);
  return response.json();
}

try {
  const before = await wallet();
  const replay = (events, source = origin) => fetch(origin + "/api/rehearsal", {
    method:"POST", headers:{"Content-Type":"application/json",origin:source}, body:JSON.stringify(events),
  });
  const paid = ["enquire","quote","accept","invoice","settle"];
  const complete = [...paid,"deliver","approve","payout"];
  assert.equal((await replay([], "https://other.invalid")).status,403);
  for (const events of [["payout"],["review"],[...paid,"reverse","deliver"],{amount:1}]) {
    assert.equal((await replay(events)).status,400);
  }
  for (const [events, expected] of [[paid,[29900,28900,0]], [complete,[29900,28900,28900]],
    [[...complete,"reverse"],[0,-1000,0]]]) {
    const {order,clock} = await (await replay(events)).json();
    assert.deepEqual([order.revenueCents, order.profitCents, clock.paidCents],expected);
    assert.equal(clock.remainingCents,100000-expected[2]);
  }
  const {clock} = await (await replay([...complete,"review"])).json();
  assert.equal(clock.status,"recovery");
  assert.equal(clock.milestones[0].gapAtDeadlineCents,71100);
  assert.equal(clock.remainingCents,971100);
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine);
    for (const theme of ["light", "dark"]) {
      const context = await fixture.newContext(origin, {
        viewport: engine === webkit ? { width: 375, height: 812 } : { width: 1360, height: 900 },
        colorScheme: theme, reducedMotion: engine === webkit ? "reduce" : "no-preference",
        serviceWorkers: "block",
      });
      const errors = [];
      await context.route("**/*", route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin === origin && (request.method() === "GET" ||
          (request.method() === "POST" && /^\/api\/(portfolio-)?rehearsal(\/|$)/.test(url.pathname)))) {
          return route.fallback();
        }
        errors.push(`Blocked ${request.method()} ${url.pathname}`);
        return route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on("pageerror", error => errors.push(error.message));
      const practice = page.locator("#practice");
      const check = async stage => {
        await page.locator(`#practice[data-stage="${stage}"]`).waitFor();
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        assert.ok(await practice.evaluate(el => document.documentElement.scrollWidth <= innerWidth + 1 &&
          el.scrollWidth <= el.clientWidth + 1), `${engine.name()} ${theme} overflow at ${stage}`);
        assert.deepEqual(errors, []);
      };
      const capture = async suffix => {
        if (theme !== (engine === webkit ? "dark" : "light")) return;
        await page.screenshot({ path: `/tmp/portfolio-${engine.name()}${suffix}.png`, animations: "disabled", fullPage: true });
      };
      await page.goto(origin + "/settings?theme=" + theme);
      await page.waitForLoadState("networkidle");
      await page.getByRole("link",{name:"Rehearse a sale"}).click();
      await check("start");
      await capture("");
      for (const label of ["Team selection", "Judge’s decision"]) {
        const toggle = practice.locator("summary").filter({hasText:label});
        await toggle.focus();
        await page.keyboard.press("Enter");
        assert.ok(await toggle.evaluate(node => node.parentElement.open));
        await toggle.click();
      }
      let stage = "start";
      const report = /BOX\s+5\.00\s*→\s*5\.75/;
      for (const action of ["enquire", "quote", "accept", "invoice", "wrong", "short", "settle", "duplicate",
        "deliver", "approve", "payout", "reverse", "review", "reset"]) {
        const previous = await practice.innerText();
        await practice.locator(`button[data-action="${action}"]`).click();
        if (["wrong", "short", "duplicate"].includes(action)) {
          await page.waitForFunction(text => {
            const el = document.querySelector("#practice");
            return el && el.innerText !== text;
          }, previous);
        } else {
          stage = action === "reset" ? "start" : action;
        }
        await check(stage);
        if (action === "settle") {
          await page.reload();
          await check("settle");
        }
        if (action === "deliver") assert.match(await practice.innerText(), report);
        if (action === "payout") await capture("-end");
        if (["invoice", "settle", "reverse", "reset"].includes(action)) assert.doesNotMatch(await practice.innerText(), report);
      }
      await context.close();
      assert.deepEqual(await wallet(), before);
      console.log(engine.name(), theme, "rehearsal passed, wallet unchanged");
    }
    await browser.close();
  }
} finally {
  await fixture.dispose();
}
