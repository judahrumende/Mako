// Read-only inventory. The input is private JSON on stdin. The output is
// created exclusively in the fleet directory with owner-only permissions.
import fs from "node:fs";
import path from "node:path";
import { fleetDirectory } from "../src/fleet-paths.js";
import { inspectDoopSlots, type DoopConfig } from "../src/commerce/doop-allocation.js";
import { withDoopMcp } from "../src/commerce/doop-mcp.js";

try {
  const input=JSON.parse(fs.readFileSync(0,"utf8")) as {accountId:string;slots:DoopConfig["slots"]};
  const id=(v:unknown)=>typeof v==="string" && /^[a-zA-Z0-9_-]{1,150}$/.test(v);
  if (!id(input.accountId) || !Array.isArray(input.slots) || input.slots.length!==10 ||
    input.slots.some(s=>!id(s.canvasId) || (s.preparedFor &&
      (!id(s.preparedFor.businessId) || !id(s.preparedFor.revision))))) throw Error("Invalid private slot inventory.");
  const config=await withDoopMcp(a=>inspectDoopSlots(a,input.accountId,input.slots));
  const home=fleetDirectory();
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(home,"doop-allocation.json"),JSON.stringify(config,null,2)+"\n",
    {flag:"wx",mode:0o600});
  console.log("Private configuration created with generation disabled.");
} catch {
  console.error("Private inspection failed. Check connection, input and existing configuration.");
  process.exitCode=1;
}
