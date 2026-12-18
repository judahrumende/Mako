import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { expect, it } from "vitest";

it("uses the same execution and result evidence for conversation turns and detailed jobs", async () => {
  const origin = "http://127.0.0.1";
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const modules = new Set(["workspace-run-activity.js", "workspace-ui.js", "workspace-library.js", "workspace-dom.js"]);
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<main></main>" });
      const file = url.pathname.slice(1);
      return modules.has(file) ? route.fulfill({
        path: fileURLToPath(new URL(`../dashboard/public/${file}`, import.meta.url)), contentType: "text/javascript",
      }) : route.abort();
    });
    await page.goto(origin);
    const cases = [
      { record: { state: "running", fresh: true, activity: "Waiting for response" }, expected: { state: "running", waiting: true, spinner: false, kind: "none" } },
      { record: { state: "running", fresh: true, activity: "Writing response", partialOutput: "Draft" }, expected: { state: "streaming", waiting: false, spinner: true, kind: "provisional", text: "Draft" } },
      { record: { state: "running", fresh: false, activity: "Writing response", partialOutput: "Draft" }, expected: { state: "unconfirmed", waiting: false, spinner: false, kind: "provisional", text: "Draft" } },
      { record: { state: "running", fresh: true, activity: "Writing response", partialOutput: "Draft", staleEvidence: ["partialOutput"], evidenceAvailability: { partialOutput: "unavailable" } },
        expected: { state: "running", waiting: false, spinner: false, kind: "provisional", text: "Draft", qualifier: "Last confirmed provisional response · Current evidence unavailable" } },
      { record: { state: "queued", dueAt: Date.now() + 60_000 }, expected: { state: "queued", waiting: false, spinner: false, kind: "none", label: "Scheduled" } },
      { record: { state: "failed", partialOutput: "Interrupted" }, expected: { state: "failed", waiting: false, spinner: false, kind: "provisional", text: "Interrupted" } },
      { record: { state: "succeeded", ownerResolved: true, hasCommittedOutput: false }, expected: { state: "succeeded", waiting: false, spinner: false, kind: "none", label: "Marked succeeded by owner · No committed response" } },
      { record: { state: "succeeded", hasCommittedOutput: false }, expected: { state: "succeeded", waiting: false, spinner: false, kind: "none", label: "Completed · No committed response" } },
      { record: { state: "succeeded", output: " **Exact committed Markdown**\n", hasCommittedOutput: true,
        evidenceAvailability: { attempts: "unavailable", subagents: "unavailable" }, staleEvidence: ["attempts", "subagents"] },
        expected: { state: "succeeded", waiting: false, spinner: false, kind: "committed", text: " **Exact committed Markdown**\n",
          notices: ["Provider attempts unavailable. Showing last confirmed records.", "Subagent records unavailable. Showing last confirmed records."] } },
    ];
    for (const { record, expected } of cases) {
      for (const shape of ["detail", "conversation"]) {
        const input = shape === "detail" ? { ...record, events: [] } : { ...record, currentActivity: record.activity, activity: [], jobExists: true };
        const result = await page.evaluate(`(async () => {
          const { executionPresentation, createRunActivity } = await import("/workspace-run-activity.js");
          const presentation = executionPresentation(${JSON.stringify(input)});
          const view = createRunActivity();
          document.querySelector("main").replaceChildren(view.element);
          view.update(presentation);
          return { state: view.element.dataset.state, waiting: view.element.dataset.waiting === "true",
            spinner: !view.element.querySelector(".ac-spinner").parentElement.hidden,
            ...presentation.result, label: presentation.label, notices: presentation.notices };
        })()`);
        expect(result, `${shape} ${JSON.stringify(record)}`).toMatchObject(expected);
      }
    }
    const tasks = await page.evaluate(`(async () => {
      const { createRunActivity } = await import("/workspace-run-activity.js");
      const view = createRunActivity("test-chat", { conversation: true });
      document.querySelector("main").replaceChildren(view.element);
      const event = { at: 100, label: "Reading file", detail: "Inventory", observation: true };
      view.update({ state: "running", label: event.label, events: [event] });
      const row = view.element.querySelector(".task-row details");
      const active = row.parentElement.getAttribute("aria-current");
      row.querySelector("summary").click();
      view.update({ state: "succeeded", label: "Completed",
        events: [{ ...event, observation: false, status: "Completed" },
          { at: 200, label: "Finished", boundary: "finish" }] });
      return { active, retained: row.isConnected && row.open && view.element.querySelector(".ws-run-disclosure").open,
        done: view.element.querySelectorAll('[data-tone="done"]').length,
        current: view.element.querySelectorAll('[aria-current="step"]').length };
    })()`);
    expect(tasks).toEqual({ active: "step", retained: true, done: 2, current: 0 });
    const pending = await page.evaluate(`(async () => {
      const { executionPresentation } = await import("/workspace-run-activity.js");
      return executionPresentation({ state: "queued", activity: [], jobExists: false, delegation: { id: "assignment" } });
    })()`);
    expect(pending).toMatchObject({ state: "queued", waiting: false, label: "Assignment pending confirmation", result: { kind: "none" } });
  } finally { await browser.close(); }
}, 15000);
