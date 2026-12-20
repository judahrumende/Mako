import type Database from "better-sqlite3";

interface SkillVersion {
  task: string;
  version: number;
  procedure: string;
  artifact: string;
}

export function initializeLearnedSkills(db: Database.Database) {
  db.exec(`
      CREATE TABLE IF NOT EXISTS learned_workflows (
        task TEXT NOT NULL, version INTEGER NOT NULL, procedure TEXT NOT NULL, artifact TEXT NOT NULL,
        source_job TEXT NOT NULL REFERENCES agent_jobs(id), PRIMARY KEY (task, version)
      );
      CREATE TABLE IF NOT EXISTS learned_workflow_history (
        task TEXT PRIMARY KEY, successes INTEGER NOT NULL DEFAULT 0, active_version INTEGER, disabled INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS job_workflow_uses (
        job_id TEXT PRIMARY KEY REFERENCES agent_jobs(id), task TEXT NOT NULL, version INTEGER,
        outcome TEXT CHECK (outcome IN ('passed', 'failed'))
      );
      CREATE TABLE IF NOT EXISTS verified_workflow_inputs (
        task TEXT NOT NULL, fingerprint TEXT NOT NULL, job_id TEXT NOT NULL UNIQUE REFERENCES agent_jobs(id),
        PRIMARY KEY (task, fingerprint)
      );
  `);
}

export class LearnedSkills {
  constructor(private readonly db: Database.Database, initialize = true) {
    if (initialize) initializeLearnedSkills(db);
  }

  pin(jobId: string, task: string): SkillVersion | undefined {
    this.db.prepare(`INSERT INTO job_workflow_uses (job_id, task, version)
      VALUES (?, ?, (SELECT active_version FROM learned_workflow_history WHERE task = ? AND disabled = 0))
      ON CONFLICT(job_id) DO NOTHING`).run(jobId, task, task);
    return this.db.prepare(`SELECT definition.task, definition.version, procedure, artifact FROM job_workflow_uses AS use
      JOIN learned_workflows AS definition USING(task, version) WHERE job_id = ?`).get(jobId) as SkillVersion | undefined;
  }

  finish(jobId: string, task: string, draft: { procedure: string; artifact: string } | undefined, verified: boolean,
    reviewedInput?: string): void {
    const previous = this.db.prepare("SELECT outcome FROM job_workflow_uses WHERE job_id = ?").pluck().get(jobId);
    if (previous !== null) return;
    this.db.prepare("UPDATE job_workflow_uses SET outcome = ? WHERE job_id = ?").run(verified ? "passed" : "failed", jobId);
    if (!verified) return;
    if (reviewedInput) {
      const added = this.db.prepare("INSERT OR IGNORE INTO verified_workflow_inputs VALUES (?, ?, ?)").run(task, reviewedInput, jobId);
      if (!added.changes) return;
    }
    if (!draft && !reviewedInput) return;
    const row = this.db.prepare(`INSERT INTO learned_workflow_history (task, successes) VALUES (?, 1)
      ON CONFLICT(task) DO UPDATE SET successes = successes + 1
      RETURNING successes, disabled`).get(task) as { successes: number; disabled: number };
    if (row.successes < 2 || row.disabled || !draft) return;
    const latest = this.db.prepare(`SELECT version, procedure, artifact FROM learned_workflows
      WHERE task = ? ORDER BY version DESC LIMIT 1`).get(task) as Omit<SkillVersion, "task"> | undefined;
    const procedure = draft.procedure.trim().replace(/\s+/g, " ");
    if (latest?.procedure.trim().replace(/\s+/g, " ") === procedure && latest.artifact === draft.artifact) return;
    const version = (latest?.version ?? 0) + 1;
    this.db.prepare("INSERT INTO learned_workflows VALUES (?, ?, ?, ?, ?)").run(task, version, draft.procedure, draft.artifact, jobId);
    if (!reviewedInput) {
      this.db.prepare("UPDATE learned_workflow_history SET active_version = ? WHERE task = ?").run(version, task);
    }
  }

  list() {
    return this.db.prepare(`SELECT definition.task, definition.version, procedure, artifact, source_job AS sourceJob,
      history.active_version AS activeVersion, history.disabled,
      (SELECT COUNT(*) FROM job_workflow_uses AS use WHERE use.task = definition.task AND use.version = definition.version) AS uses,
      (SELECT COUNT(*) FROM job_workflow_uses AS use WHERE use.task = definition.task AND use.version = definition.version AND outcome = 'passed') AS passed
      FROM learned_workflows AS definition JOIN learned_workflow_history AS history USING(task)
      ORDER BY definition.task, definition.version DESC LIMIT 100`).all();
  }

  select(task: string, version: number | null): void {
    if (version !== null && !this.db.prepare("SELECT 1 FROM learned_workflows WHERE task = ? AND version = ?").get(task, version)) {
      throw new Error("Skill version not found.");
    }
    const change = version === null
      ? this.db.prepare("UPDATE learned_workflow_history SET disabled = 1 WHERE task = ?").run(task)
      : this.db.prepare("UPDATE learned_workflow_history SET active_version = ?, disabled = 0 WHERE task = ?").run(version, task);
    if (!change.changes) throw new Error("Skill not found.");
  }
}
