import fs from "node:fs";
import path from "node:path";
import { withSalesLock } from "../../dispatch-lock.js";
import { readBusinessThread, recoverBusinessInbox } from "../../integrations/business-sales.js";
import { spendingTools } from "./spending-tools.js";

const home = process.env.ARCHIPELAGO_HOME;
if (!home || !path.basename(home).startsWith("archipelago-business-state-")) throw new Error("Disposable fixture required");
const [, , interruption, logId] = process.argv;
Date.now = () => Date.parse("2026-01-31T23:59:00Z");
let dispatched = false;
const provider = spendingTools(name => {
  dispatched = true;
  fs.writeSync(1, name);
  if (interruption === "before report" || interruption === "during recovery") process.exit(79);
});
globalThis.fetch = async (url, init) => {
  const response = await provider(url, init);
  if (!dispatched) return response;
  const rpc = await response.json();
  rpc.result.content[0].text = JSON.stringify({ successful: true, log_id: logId, data: { messages: [] },
    instant_charge: { amount: "0.005", currency: "USD" } });
  return Response.json(rpc);
};
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (to !== path.join(home, "business-sales.json")) return rename(from, to);
  if (interruption === "before reservation" || dispatched && interruption === "after report") process.exit(79);
  rename(from, to);
  if (interruption === "after reservation" || dispatched && interruption === "after settings") process.exit(79);
};
if (interruption === "during recovery") await withSalesLock(home, recoverBusinessInbox);
else await withSalesLock(home, lease => readBusinessThread(lease, "thread", () => {}));
