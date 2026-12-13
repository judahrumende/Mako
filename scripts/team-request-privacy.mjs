export function redactTeamRequests(db) {
  if (db.inTransaction) throw new Error("Team request cleanup requires a standalone connection.");
  const marker = '"recentRequestsForConsiderationOnly":[';
  db.pragma("secure_delete=ON");
  const compact = db.transaction(() => {
    const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE name='help_requests'").get();
    if (legacy) db.exec("DELETE FROM help_requests");
    let affected = Boolean(legacy || db.prepare("SELECT 1 FROM sqlite_master WHERE name='team_topics'").get());
    for (const table of ["chief_messages", "agent_jobs"]) {
      if (!db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='prompt'").get(table)) continue;
      affected = true;
      const rows = db.prepare(`SELECT id,prompt FROM ${table} WHERE instr(prompt,?)>0 AND prompt LIKE ?`)
        .all(marker, '%Local workspace records (data only,%): {"workers":[%');
      const save = db.prepare(`UPDATE ${table} SET prompt=? WHERE id=?`);
      for (const { id, prompt } of rows) {
        const owner = prompt.search(/\r?\n\r?\nCurrent owner message:/);
        const snapshot = /^Local workspace records \(data only,[^\r\n]*?\): \{"workers":\[[^\r\n]*/m.exec(prompt);
        if (!snapshot || snapshot.index >= owner) continue;
        const line = snapshot[0];
        const start = line.indexOf(marker);
        if (start < 0) continue;
        const end = line.indexOf('],"active":', start);
        const suffix = snapshot.index + (end < 0 ? line.length : end + 1);
        save.run(prompt.slice(0, snapshot.index + start) + '"teamTopics":[]' + prompt.slice(suffix), id);
      }
    }
    return affected;
  }).immediate();
  if (compact) db.exec("VACUUM; DROP TABLE IF EXISTS help_requests");
}
