const start = ["Run the setup check", "This checks the project again without starting an agent.", "", "./scripts/archipelago.sh doctor"];
const reopen = ["Open Archipelago again", "Double-click Start Archipelago.command in Finder. If the same message returns, this step did not fix it."];
const node = ["Install Node.js 22", "Choose version 22 and download the macOS installer.", "https://nodejs.org/en/download"];
const guides = {
  "node-missing": ["Node.js is missing", node, reopen],
  "node-version": ["Node.js is the wrong version", node, ["Check your version", "Open a new Terminal window. The version should start with v22. The launcher can also find Node.js 22 installed alongside another version.", "", "node --version"], reopen],
  project: ["Some project files are missing", ["Open the full project folder", "Keep the launcher with the project’s scripts and package files. Don’t move the launcher by itself."], reopen],
  manager: ["The package manager could not start", ["Install the project’s pnpm version", "Read the pnpm installation guide, then install the version listed in package.json.", "https://pnpm.io/installation"], reopen],
  dependencies: ["App dependencies are missing", reopen],
  install: ["Dependencies could not install", ["Check your connection", "Open the package registry in your browser. If it won’t load, reconnect first.", "https://registry.npmjs.org/"], ["Check free disk space", "Open System Settings, then General → Storage. Make some space if your disk is nearly full."], reopen],
  build: ["Archipelago could not build", start, ["Try the build again", "Run this in Terminal from the project folder. If it fails again, share the first build error with the maintainer.", "", "./scripts/archipelago.sh"]],
  database: ["The local database could not start", ["Repair the database dependency", "Run this from the project folder using Node.js 22. This rebuilds the dependency, not your data.", "", "./scripts/archipelago.sh repair-database"], start, reopen],
  storage: ["Archipelago cannot use its data folder", ["Check the data folder", "In Finder, check available space and your user’s Read & Write access. If you set ARCHIPELAGO_HOME, check that it points to a real folder. Don’t delete existing data."], start, reopen],
  "port-invalid": ["The dashboard port is invalid", ["Use the default port", "Run this from the project folder to start without a port override.", "", "env -u PORT ./scripts/archipelago.sh dashboard"]],
  "port-busy": ["The dashboard port is busy", ["Check for an open dashboard", "If Archipelago is already open, use that tab. Otherwise go to the next step."], ["Try another port", "Run this from the project folder, then open the address it prints.", "", "PORT=4174 ./scripts/archipelago.sh dashboard"]],
  startup: ["Archipelago did not start", start, ["Share the setup error", "If the check still fails, share the short error code and what step stopped. Don’t send API keys."]],
};

const $ = id => document.getElementById(id);
const select = $("issue");
const command = $("command");
const copy = $("copy-command");
const copyStatus = $("copy-status");
const folder = location.protocol === "file:" ? decodeURIComponent(new URL(".", location.href).pathname) : "";
const quotedFolder = folder ? "'" + folder.replaceAll("'", "'\\''") + "'" : "";
const terminalCommand = value => value && quotedFolder && value !== "node --version"
  ? "cd " + quotedFolder + " && " + value : value ?? "";

copy.onclick = async () => {
  const text = command.textContent;
  try {
    await navigator.clipboard.writeText(text);
    if (command.textContent === text) copyStatus.textContent = "Copied. Paste it into Terminal.";
  } catch {
    if (command.textContent !== text) return;
    const range = document.createRange();
    range.selectNodeContents(command);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    copyStatus.textContent = "Command selected. Press ⌘C, then paste it into Terminal.";
  }
};
for (const [code, [title]] of Object.entries(guides)) select.add(new Option(title, code));
const incoming = location.hash.slice(1);
select.value = Object.hasOwn(guides, incoming) ? incoming : "startup";
let index = -1;

function render(focus = false) {
  const [reason, ...steps] = guides[select.value];
  const step = steps[index];
  $("step").textContent = step ? `Step ${index + 1} of ${steps.length}` : "";
  $("title").textContent = step?.[0] ?? reason;
  $("instruction").textContent = step?.[1] ?? "Follow one step at a time.";
  $("link").hidden = !step?.[2];
  if (step?.[2]) {
    $("link").href = step[2];
    $("link").textContent = "Open website";
  } else $("link").removeAttribute("href");
  $("command-box").hidden = !step?.[3];
  command.textContent = terminalCommand(step?.[3]);
  copyStatus.textContent = "";
  $("progress").max = steps.length;
  $("progress").value = index + 1;
  $("back").hidden = !step;
  $("next").textContent = !step ? "Fix it" : index + 1 === steps.length ? "Back to overview" : "Continue";
  if (focus) $("title").focus();
}
select.onchange = () => { index = -1; render(true); };
$("next").onclick = () => { index = index + 2 === guides[select.value].length ? -1 : index + 1; render(true); };
$("back").onclick = () => { index--; render(true); };
render();
