# Browse an agent workspace

The workspace lists the agent's files and folders and previews text files. Use a fixture with known contents.

## Sub-features

- `workspace-root` lists the root directory when the agent page opens.
- `workspace-folder` navigates into a directory and back.
- `workspace-preview` shows the contents of a text file.

## How to get to it (user POV)

Select an agent from the dashboard. Choose a file or folder in **Workspace**.

## Driving it with Playwright and HTTP

Preconditions: Doctor passes. Start the browser, then run `cli init verify-workspace 'Work only on approved fixture files.'`. Seed `mkdir -p "$RUN/fleet/agents/verify-workspace/workspace/notes"` and `printf 'Workspace verification sentinel\n' >"$RUN/fleet/agents/verify-workspace/workspace/notes/summary.txt"`.

- **Open root.** Run `browse goto "$ORIGIN/agents?agent=verify-workspace#workspace"`. Check that `#workspace-files` lists `notes`.
- **Open file.** Run `browse click 'getByRole("button", { name: "notes/", exact: true })'`, then `browse click 'getByRole("button", { name: "summary.txt", exact: true })'`. Confirm `#workspace-preview` shows `Workspace verification sentinel`. Use `browse snapshot --filename=workspace-preview.yaml` and `browse screenshot --filename=workspace-preview.png`.
- **Confirm artifact and navigation.** Run `curl --noproxy '*' -fsS "$ORIGIN/api/agents/verify-workspace/workspace?path=notes%2Fsummary.txt&preview" -o "$EVIDENCE/workspace-preview.json"`. Compare the rendered text with the fixture. Run `browse click '#workspace-up'` and confirm the root lists `notes` again.

## Gotchas

- The workspace is separate per agent. Seed the file under the exact agent ID being browsed.
- A file listing without the known preview text is insufficient. Do not bypass the workspace by supplying an absolute path.
