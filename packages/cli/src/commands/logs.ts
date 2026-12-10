import { agentDirectory, loadAgent, stateFile } from "@conway/automaton/config.js";
import { createDatabase } from "@conway/automaton/state/database.js";

const directory = agentDirectory(process.argv[3] ?? "");
loadAgent(directory);
const db = createDatabase(stateFile(directory));
try {
  console.log(JSON.stringify(db.getRecentTurns(20), null, 2));
} finally {
  db.close();
}
