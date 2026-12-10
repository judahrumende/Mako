import { agentDirectory, loadAgent, stateFile } from "@conway/automaton/config.js";
import { createDatabase } from "@conway/automaton/state/database.js";

const directory = agentDirectory(process.argv[3] ?? "");
const { name } = loadAgent(directory);
const db = createDatabase(stateFile(directory));
try {
  console.log(JSON.stringify({ name, state: db.getAgentState(), turns: db.getTurnCount() }, null, 2));
} finally {
  db.close();
}
