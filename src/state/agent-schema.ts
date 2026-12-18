import type Database from "better-sqlite3";
import { JobStore } from "./jobs.js";
import { initializeConversations, initializeWorkSessions, initializeDelegations } from "./conversation-schema.js";
import { initializeChiefActivity } from "./chief-activity.js";
import { initializeConversationFiles } from "./conversation-files.js";
import { initializeConversationMail } from "./conversation-mail.js";
import { initializeSubagents } from "./subagents.js";
import { initializeDelegatedFileReads } from "./delegated-file-reads.js";
import { initializeLearnedSkills } from "../agent/learned-skills.js";
import { preserveHistoricalEvidenceCoverage } from "./job-evidence-coverage.js";

export function initializeAgentDomains(db: Database.Database) {
  preserveHistoricalEvidenceCoverage(db);
  new JobStore(db);
  initializeConversations(db);
  initializeWorkSessions(db);
  initializeChiefActivity(db);
  initializeConversationFiles(db);
  initializeDelegations(db);
  initializeConversationMail(db);
  initializeSubagents(db);
  initializeDelegatedFileReads(db);
  initializeLearnedSkills(db);
}
