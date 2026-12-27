import { readAgentSnapshot, upgradeExistingAgents } from "../../state/agent-snapshot.js";
import { agentSchemaVersion } from "../../state/database.js";

if (!process.send || process.env.ARCHIPELAGO_ALLOW_PAID !== "0" || !process.env.ARCHIPELAGO_HOME?.includes("mako-command-history-")) {
  throw new Error("Run only through the disposable command history fixture.");
}
const chief = "chief-of-staff";
process.once("message", () => {
  const unavailable = upgradeExistingAgents([chief]);
  process.send!({ unavailable, version: readAgentSnapshot(chief, agentSchemaVersion) });
  process.disconnect();
});
process.send(readAgentSnapshot(chief, agentSchemaVersion));
