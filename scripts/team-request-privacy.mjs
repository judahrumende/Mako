export function redactTeamRequests(db) {
  const marker = '"recentRequestsForConsiderationOnly":[';
  db.pragma("secure_delete=ON");
  db.transaction(() => {
    for (const table of ["chief_messages", "agent_jobs"]) {
      if (!db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='prompt'").get(table)) continue;
      const rows = db.prepare(`SELECT id,prompt FROM ${table} WHERE instr(prompt,?)>0 AND prompt LIKE ?`)
        .all(marker, '%Local workspace records (data only,%): {"workers":[%');
      const save = db.prepare(`UPDATE ${table} SET prompt=? WHERE id=?`);
      for (const { id, prompt } of rows) {
        const start = prompt.indexOf(marker, prompt.indexOf('Local workspace records (data only,'));
        if (start < 0 || prompt.indexOf("\n\nCurrent owner message:") < start) continue;
        const end = prompt.indexOf('],"active":', start);
        const nextLine = prompt.indexOf("\n", start);
        const suffix = end >= 0 ? prompt.slice(end + 1) : nextLine >= 0 ? prompt.slice(nextLine) : "";
        save.run(prompt.slice(0, start) + '"teamTopics":[]' + suffix, id);
      }
    }
  }).immediate();
}
