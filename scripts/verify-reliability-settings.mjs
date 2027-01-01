import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

// Disposable fleet only: no live providers, no real Jobs, no GitHub writes.
let originUrl;
const fixture = await createBrowserFixture({ prefix: "archipelago-reliability-settings-" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const history = await import("../src/state/reliability-history.ts");
  originUrl = await fixture.listen(createDashboardServer());
  const source = digest("fixture-source-tree");
  const build = "mako@0.0.0-fixture";
  let jobRuntime;
  let dashboard;

  const states = [
    {
      name: "empty",
      setup() {},
      expect: ["No maintenance incident has been recorded yet."],
    },
    {
      name: "unavailable",
      setup() {
        // Storage that is not owner-private makes the read path report unavailable.
        mkdirSync(storage(), { recursive: true, mode: 0o755 });
        chmodSync(storage(), 0o755);
      },
      expect: ["Reliability evidence unavailable. The saved history could not be read."],
      unavailableOnly: true,
    },
    {
      name: "incident",
      setup() {
        chmodSync(storage(), 0o700);
        for (let index = 0; index < 3; index++) {
          jobRuntime = history.observeIncident({
            scope: "job-runtime", fingerprint: digest("job-runtime:execution-fail:internal"),
            sourceDigest: source, buildIdentity: build,
          });
        }
        assert.equal(jobRuntime.observationCount, 3);
      },
      expect: ["Incident · job-runtime", "Observations: 3", `Installed build: ${build}`, "Raw Job errors are not stored."],
      absent: ["Fixture reproduction"],
    },
    {
      name: "held",
      setup() {
        const result = history.prepareSyntheticReproduction({
          incidentId: jobRuntime.id, sourceDigest: source, synthetic: true,
          evidence: { scope: "storage", failureKind: "internal" },
        });
        assert.deepEqual(result, { status: "held", reason: "incident-scope-mismatch" });
        history.observeJobFailure("auth", "before-start", () => ({ sourceDigest: source, buildIdentity: build }));
      },
      expect: [
        "Fixture reproduction held. The evidence belongs to a different part of Mako.",
        "Fixture reproduction held. This failure class has no safe reproduction format.",
      ],
    },
    {
      name: "created",
      setup() {
        dashboard = history.observeIncident({
          scope: "dashboard", fingerprint: digest("dashboard:timeout"),
          sourceDigest: source, buildIdentity: build,
        });
        const result = history.prepareSyntheticReproduction({
          incidentId: dashboard.id, sourceDigest: source, synthetic: true,
          evidence: { scope: "dashboard", failureKind: "timeout" },
        });
        assert.equal(result.status, "created", JSON.stringify(result));
      },
      expect: [
        "Incident · dashboard",
        "Fixture reproduction created. The private artifact expires within seven days.",
        "Fixture reproduction held. The evidence belongs to a different part of Mako.",
      ],
    },
    {
      name: "expired",
      setup() {
        const expired = history.observeIncident({ scope: "dashboard", fingerprint: digest("dashboard:expired"), sourceDigest: source, buildIdentity: build });
        const result = history.prepareSyntheticReproduction({ incidentId: expired.id, sourceDigest: source, synthetic: true,
          evidence: { scope: "dashboard", failureKind: "timeout" }, now: Date.now() - 8 * 24 * 60 * 60 * 1000 });
        assert.equal(result.status, "created", JSON.stringify(result));
      },
      expect: ["Fixture reproduction expired. The artifact is no longer available."],
    },
    {
      name: "missing",
      setup() {
        const missing = history.observeIncident({ scope: "dashboard", fingerprint: digest("dashboard:missing"), sourceDigest: source, buildIdentity: build });
        const result = history.prepareSyntheticReproduction({ incidentId: missing.id, sourceDigest: source, synthetic: true,
          evidence: { scope: "dashboard", failureKind: "timeout" } });
        assert.equal(result.status, "created", JSON.stringify(result));
        rmSync(path.join(storage(), "artifacts"), { recursive: true, force: true });
      },
      expect: ["Fixture reproduction unavailable. Its private artifact is missing."],
    },
  ];

  const widths = [1440, 390, 320];
  const results = [];
  for (const state of states) {
    state.setup();
    for (const [engineName, engine] of [["chromium", chromium], ["webkit", webkit]]) {
      const browser = await fixture.launchBrowser(engine);
      const backgrounds = {};
      for (const theme of ["Light", "Dark"]) {
        for (const width of widths) {
          const background = await verifyPage({ browser, state, theme, width, engineName });
          backgrounds[`${theme}-${width}`] = background;
        }
      }
      for (const width of widths) {
        assert.notEqual(backgrounds[`Light-${width}`], backgrounds[`Dark-${width}`],
          `${engineName} ${state.name} ${width}: light and dark canvases must differ`);
      }
      await browser.close();
      results.push(`${engineName} ${state.name} light/dark × 1440/390/320 passed`);
    }
    if (state.name === "unavailable") await verifyUnavailableOnFetchFailure(state);
    if (state.name === "created") verifyArtifacts();
  }
  console.log(results.join("\n"));
  console.log("Reliability Settings browser verification passed.");
} finally {
  await fixture.dispose();
}

function digest(text) {
  return "sha256:" + createHash("sha256").update(text).digest("hex");
}

async function getJson(pathname) {
  const response = await fetch(new URL(pathname, originUrl));
  assert.ok(response.ok, `${pathname} ${response.status}`);
  return response.json();
}

function storage() {
  return path.join(process.env.ARCHIPELAGO_HOME, "reliability");
}

function listStorage() {
  if (!existsSync(storage())) return "absent";
  const entries = [];
  const walk = directory => {
    for (const name of readdirSync(directory).sort()) {
      const file = path.join(directory, name);
      const info = statSync(file);
      entries.push([path.relative(storage(), file), info.size, info.mtimeMs, info.isDirectory() ? 0 : info.mode & 0o777]);
      if (info.isDirectory()) walk(file);
    }
  };
  walk(storage());
  return entries;
}

async function snapshot() {
  return JSON.stringify({
    jobs: await getJson("/api/jobs"),
    reliability: await getJson("/api/reliability"),
    storage: listStorage(),
  });
}

function verifyArtifacts() {
  const directory = path.join(storage(), "artifacts");
  if (!existsSync(directory)) return;
  for (const name of readdirSync(directory)) {
    const file = path.join(directory, name);
    assert.equal(statSync(file).mode & 0o077, 0, "artifact must be owner-private");
    const body = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(Object.keys(body.evidence).sort(), ["failureKind", "scope"]);
  }
}

async function verifyPage({ browser, state, theme, width, engineName }) {
  const context = await fixture.newContext(originUrl, { viewport: { width, height: 800 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const mutating = [];
  page.on("request", request => {
    if (request.method() !== "GET" && request.method() !== "HEAD") mutating.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.goto(`${originUrl}/settings`);
  await page.getByRole("radio", { name: theme, exact: true }).click();
  await page.reload();
  await page.getByRole("radio", { name: theme, exact: true }).waitFor();
  assert.ok(await page.getByRole("radio", { name: theme, exact: true }).isChecked());
  await page.waitForFunction(() => !document.body.innerText.includes("Checking job availability…"));

  const section = page.locator("#reliability");
  await section.getByRole("heading", { name: "Reliability" }).waitFor();
  for (const text of state.expect) await section.getByText(text, { exact: false }).first().waitFor();
  for (const text of state.absent ?? []) assert.equal(await page.getByText(text, { exact: false }).count(), 0, text);
  const innerText = await section.innerText();
  assert.ok(!innerText.includes(fixture.fleet), "private fleet path must not be shown");
  assert.ok(!/reliability\/artifacts|fixturePath/.test(innerText), "artifact path must not be shown");
  if (state.name !== "empty" && state.name !== "unavailable") assert.match(innerText, /Source digest: sha256:[a-f0-9]{64}/);

  // Refresh must be read-only: no Jobs, reliability rows, reproductions or artifacts are created.
  const before = await snapshot();
  const check = page.getByRole("button", { name: "Check again" });
  await check.click();
  await check.click();
  await page.waitForFunction(() => !document.body.innerText.includes("Checking job availability…"));
  await page.reload();
  await section.getByRole("heading", { name: "Reliability" }).waitFor();
  assert.equal(await snapshot(), before, "refresh must not trigger work or change stored evidence");
  assert.deepEqual(mutating, [], "Settings must issue only GET requests");

  const status = await page.locator("[role=status]").filter({ hasText: /Jobs|fixture|Couldn’t check/ }).first().innerText();
  assert.ok(status.length > 0);

  // Narrow and wide layouts: no document overflow and no reliability descendant past its card.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, `${engineName} ${state.name} ${theme} ${width}: document overflows by ${overflow}px`);
  const clipped = await section.evaluate(card => {
    const box = card.getBoundingClientRect();
    return [...card.querySelectorAll("*")].filter(child => child.getBoundingClientRect().right > box.right + 1)
      .map(child => `${child.tagName}: ${child.textContent.slice(0, 60)}`);
  });
  assert.deepEqual(clipped, [], `${engineName} ${state.name} ${theme} ${width}: reliability content overflows its card`);

  const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await context.close();
  return background;
}

async function verifyUnavailableOnFetchFailure(state) {
  const browser = await fixture.launchBrowser(chromium);
  const context = await fixture.newContext(originUrl, { viewport: { width: 1440, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.route("**/api/reliability", route => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
  await page.goto(`${originUrl}/settings`);
  await page.locator("#reliability").getByText(state.expect[0]).waitFor();
  await context.close();
  await browser.close();
}
