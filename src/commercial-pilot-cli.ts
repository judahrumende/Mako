import path from "node:path";
import { openWorkspace } from "./agent/workspace.js";
import { commercialPilot } from "./commercial-pilot.js";
import { parsePilotEvent, parsePilotQuote, pilotApprovalRef, pilotDate, pilotOrderId } from "./commercial-pilot-input.js";
import { openPilotLedger } from "./commercial-pilot-storage.js";
import { comparePilotFiles, compareWorkFiles } from "./skills/supplier-export.js";

export const pilotUsage = "pilot open QUOTE.json [BEFORE.csv AFTER.csv] | record ORDER ENTRY.json | " +
  "prepare ORDER [BEFORE.csv AFTER.csv] | revise ORDER APPROVAL_REF BEFORE.csv AFTER.csv | " +
  "show ORDER | list | due YYYY-MM-DD | compare BEFORE.csv AFTER.csv";

function readFile(file: string, maxBytes: number) {
  const absolute = path.resolve(file);
  return openWorkspace(path.dirname(absolute), maxBytes).read(path.basename(absolute));
}

function files(before: string, after: string) {
  return {
    beforeName: path.basename(before), afterName: path.basename(after),
    before: readFile(before, 256 * 1024), after: readFile(after, 256 * 1024),
  };
}

export function runCommercialPilot(args: string[]) {
  const [command, first, second, third, fourth] = args;
  const usage = new Error(`Use ${pilotUsage}.`);
  if (command === "compare" && first && second && args.length === 3) return compareWorkFiles(files(first, second));
  const compare = (before: string, after: string) => comparePilotFiles(files(before, after));
  const db = openPilotLedger();
  try {
    const pilot = commercialPilot(db);
    if (command === "open" && first && (args.length === 2 || (args.length === 4 && second && third))) {
      const quote = parsePilotQuote(JSON.parse(readFile(first, 16 * 1024)));
      if (quote.kind === "audit" && second && third) return pilot.open(quote, compare(second, third));
      if (quote.kind === "implementation" && !second) return pilot.open(quote, null);
      throw new Error("Provide two approved CSVs for an audit. For an implementation, provide them after funding.");
    }
    if (command === "record" && first && second && args.length === 3) {
      return pilot.record(pilotOrderId(first), parsePilotEvent(JSON.parse(readFile(second, 16 * 1024))));
    }
    if (command === "prepare" && first) {
      if (args.length === 2) return pilot.prepare(pilotOrderId(first));
      if (args.length === 4 && second && third) return pilot.prepare(pilotOrderId(first), () => compare(second, third));
    }
    if (command === "revise" && args.length === 5 && third && fourth) {
      return pilot.revise(pilotOrderId(first), pilotApprovalRef(second), () => compare(third, fourth));
    }
    if (command === "show" && first && args.length === 2) return pilot.show(pilotOrderId(first));
    if (command === "list" && args.length === 1) return pilot.list();
    if (command === "due" && args.length === 2) {
      const date = pilotDate(first);
      return pilot.list().filter(({ order, deliveryReceipt, followUp, correction }) =>
        order.kind === "audit" && order.nextUpdateOn && order.nextUpdateOn <= date &&
        deliveryReceipt && (!correction || correction.deliveryReceipt) && !followUp);
    }
    throw usage;
  } finally {
    db.close();
  }
}
