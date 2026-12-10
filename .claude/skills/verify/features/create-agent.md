# Create an agent

The setup wizard saves an idle agent and its OpenRouter key. The terminal `init` command initializes an agent with an externally managed key.

## Sub-features

- `setup-open` opens the six-step wizard from the home header, empty state, or Agents panel.
- `setup-ideas` matches editable mission ideas to a planning budget without saving the budget or authorizing spending.
- `setup-cancel` discards the draft before saving.
- `setup-save` creates a local agent and puts it in the portfolio.
- `setup-cli` initializes an agent in a terminal.

## How to get to it (user POV)

Open `/` and select **Create agent**. The Agents panel has the same action. For terminal setup, run `node dist/index.js init` with an ID and instructions.

## Driving it with Playwright and the CLI

Preconditions: Doctor passes on an empty fleet. The browser is open at `/`. Use the fake credentials below.

- **Open and cancel.** Run `browse click '#add-agent'`, then `browse fill '#agent-name' 'Discard this draft'` and `browse click '#close-dialog'`. Confirm `cli list` still prints `[]`.
- **Create.** Run this block and retain its output. For an entry point change, repeat the journey in a new fleet from each affected button.

  ```bash
  browse snapshot --filename=setup-before.yaml >>"$EVIDENCE/browser.log" 2>&1
  browse run-code 'async page => {
    await page.locator("#add-agent").click();
    const wizard = page.getByRole("dialog", { name: "Create Chief of Staff" });
    for (const [label, value] of [
      ["Agent name", "Verify Research"],
      ["How much do you want to invest?", "0"],
      ["What should it do?", "Summarize approved fixture data."],
      ["OpenRouter API key", "test-openrouter"],
    ]) {
      if (label === "OpenRouter API key") {
        await wizard.getByRole("heading", { name: "Set up money", exact: true }).waitFor({ state: "visible" });
        await wizard.getByRole("button", { name: "Continue", exact: true }).click();
        await wizard.getByRole("heading", { name: "OpenRouter API key", exact: true }).waitFor({ state: "visible" });
      }
      await wizard.getByLabel(label, { exact: true }).fill(value);
      await wizard.getByRole("button", { name: "Continue", exact: true }).click();
    }
    const id = await wizard.getByLabel("Local workspace ID", { exact: true }).inputValue();
    if (id !== "chief-of-staff") throw new Error(`Unexpected workspace ID: ${id}`);
    const response = page.waitForResponse(reply =>
      reply.url().endsWith("/api/agents") && reply.request().method() === "POST");
    await wizard.getByRole("button", { name: "Create agent", exact: true }).click();
    if ((await response).status() !== 201) throw new Error("Agent creation did not return HTTP 201");
    await page.locator("#home-announcement").filter({ hasText: "Verify Research is configured" }).waitFor({ state: "attached" });
    await page.locator("#agent-list a[href=\"/agents?agent=chief-of-staff\"]").first().waitFor();
    console.log("Created Verify Research via the dashboard: HTTP 201.");
  }' >>"$EVIDENCE/browser.log" 2>&1
  browse snapshot --filename=setup-after.yaml >>"$EVIDENCE/browser.log" 2>&1
  browse screenshot --filename=setup-after.png >>"$EVIDENCE/browser.log" 2>&1
  ```

- **Confirm persistence.** Reload `/`, reopen `Verify Research` from the fleet, and read the same agent independently:

  ```bash
  browse reload >>"$EVIDENCE/browser.log" 2>&1
  browse click '#agent-list a[href="/agents?agent=chief-of-staff"]' >>"$EVIDENCE/browser.log" 2>&1
  curl --noproxy '*' -fsS "$ORIGIN/api/agents/chief-of-staff" -o "$EVIDENCE/created-agent.json"
  cli jobs chief-of-staff >"$EVIDENCE/created-agent-jobs.json"
  node --input-type=module - "$EVIDENCE/created-agent.json" "$EVIDENCE/created-agent-jobs.json" "$RUN/fleet/agents/chief-of-staff" <<'JS' | tee "$EVIDENCE/setup-proof.log"
  import assert from "node:assert/strict";
  import { readFileSync, statSync } from "node:fs";
  import { join } from "node:path";
  const [detailFile, jobsFile, folder] = process.argv.slice(2);
  const detail = JSON.parse(readFileSync(detailFile, "utf8"));
  assert.equal(detail.name, "Verify Research");
  assert.equal(detail.state, "idle");
  assert.deepEqual(detail.providerChain, ["openrouter"]);
  assert.deepEqual(JSON.parse(readFileSync(jobsFile, "utf8")), []);
  const config = readFileSync(join(folder, "agent.json"), "utf8");
  for (const provider of detail.providerChain) {
    const credential = join(folder, "credentials", `${provider}.key`);
    assert.equal(statSync(credential).mode & 0o777, 0o600);
    assert.ok(!config.includes(`test-${provider}`));
  }
  console.log("Agent persisted idle with no jobs and private credential files.");
  JS
  ```

- **Use the terminal.** Run `cli init verify-terminal 'Write only assigned fixtures.'`, then `cli inspect verify-terminal` and `cli jobs verify-terminal`. Expect the ID and no jobs. Supply the CLI agent's key separately before running it.

## Gotchas

- The first agent uses `chief-of-staff`. For later agents, the name populates the workspace ID until the operator edits it.
- The wizard saves keys without testing them. Provider authentication and the paid key/model actions need separately approved credentials.
- Use `#agent-list` when verifying the fleet row. The same agent may also be in the sidebar and workspace list.
