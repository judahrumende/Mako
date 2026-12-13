function matches(db, table, columns) {
  const names = db.prepare(`SELECT p.name FROM sqlite_schema s, pragma_table_info(s.name) p
    WHERE s.type='table' AND s.name=?`).pluck().all(table);
  return columns.every(column => names.includes(column));
}

export function redactTeamRequests(db, fleetDomain) {
  if (db.inTransaction) throw new Error("Team request cleanup requires a standalone connection.");
  if (fleetDomain === "ledger" || (!fleetDomain &&
    matches(db, "transfers", ["revision", "workerId", "managerId", "previousRevision", "transferredAt"]))) {
    const legacy = matches(db, "help_requests", fleetDomain === "ledger"
      ? ["task"] : ["id", "requester", "managerId", "workerId", "revision", "task"]);
    db.pragma("secure_delete=ON");
    if (legacy) db.exec("DELETE FROM help_requests");
    db.exec("VACUUM");
    if (legacy) db.exec("DROP TABLE help_requests");
    return;
  }
  const prompts = [];
  if (matches(db, "chief_messages", ["id", "conversationId", "text", "prompt", "createdAt"])) prompts.push("chief_messages");
  if (matches(db, "agent_jobs", ["id", "trigger", "prompt", "due_at", "state", "effect_started"])) prompts.push("agent_jobs");
  if (!fleetDomain && !prompts.length) return;
  const marker = '"recentRequestsForConsiderationOnly":[';
  db.pragma("secure_delete=ON");
  db.transaction(() => {
    for (const table of prompts) {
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
  }).immediate();
  db.exec("VACUUM");
}
