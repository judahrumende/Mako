#!/usr/bin/env node
import { createRequire } from "node:module";

const { version } = createRequire(import.meta.url)("../package.json");
const args = process.argv.slice(2);
const command = args[0];

async function main(): Promise<void> {
  switch (command) {
    case "-v":
    case "--version":
      console.log(`Archipelago creator CLI v${version}`);
      break;
    case "status":
      await import("./commands/status.js");
      break;
    case "logs":
      await import("./commands/logs.js");
      break;
    default:
      console.log(`
Archipelago creator CLI v${version}

Usage:
  archipelago-cli status ID                 Show agent status
  archipelago-cli logs ID                   View agent logs
  archipelago-cli --version                   Show version
`);
  }
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
