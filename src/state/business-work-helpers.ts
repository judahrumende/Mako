import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

export type BusinessHelperAttempt={
  helperId:string;businessId:string;workKey:string;claimant:string;generation:number;jobId:string;taskId:string;taskSha256:string;
  state:"running"|"succeeded"|"blocked"|"failed";output:string|null;outputSha256:string|null;
};

export function initializeBusinessWorkHelpers(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS business_work_helper_attempts(
    helperId TEXT PRIMARY KEY,businessId TEXT NOT NULL,workKey TEXT NOT NULL,claimant TEXT NOT NULL,
    generation INTEGER NOT NULL,jobId TEXT NOT NULL,taskId TEXT NOT NULL,taskSha256 TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','succeeded','blocked','failed')),
    output TEXT,outputSha256 TEXT,startedAt INTEGER NOT NULL,finishedAt INTEGER,
    UNIQUE(workKey,generation,taskId));
    CREATE INDEX IF NOT EXISTS business_work_helper_attempt_job ON business_work_helper_attempts(jobId,state);`);
}

export function beginBusinessHelperAttempt(db:Database.Database,attempt:Omit<BusinessHelperAttempt,"state"|"output"|"outputSha256">,now:number){
  const existing=db.prepare<[string],BusinessHelperAttempt>("SELECT * FROM business_work_helper_attempts WHERE helperId=?").get(attempt.helperId);
  if(existing){
    if(existing.businessId!==attempt.businessId||existing.workKey!==attempt.workKey||existing.claimant!==attempt.claimant||
      existing.generation!==attempt.generation||existing.jobId!==attempt.jobId||existing.taskId!==attempt.taskId||existing.taskSha256!==attempt.taskSha256)
      throw Error("Business helper attempt identity changed.");
    return existing;
  }
  db.prepare(`INSERT INTO business_work_helper_attempts(helperId,businessId,workKey,claimant,generation,jobId,taskId,taskSha256,state,startedAt)
    VALUES(?,?,?,?,?,?,?,?, 'running',?)`).run(attempt.helperId,attempt.businessId,attempt.workKey,attempt.claimant,
    attempt.generation,attempt.jobId,attempt.taskId,attempt.taskSha256,now);
  return db.prepare<[string],BusinessHelperAttempt>("SELECT * FROM business_work_helper_attempts WHERE helperId=?").get(attempt.helperId)!;
}

export function completeBusinessHelperAttempt(db:Database.Database,helperId:string,output:string,now:number){
  const outputSha256=createHash("sha256").update(output,"utf8").digest("hex");
  const prior=db.prepare<[string],BusinessHelperAttempt>("SELECT * FROM business_work_helper_attempts WHERE helperId=?").get(helperId);
  if(prior?.state==="succeeded")return prior.output===output&&prior.outputSha256===outputSha256;
  const changed=db.prepare(`UPDATE business_work_helper_attempts SET state='succeeded',output=?,outputSha256=?,finishedAt=?
    WHERE helperId=? AND state='running'`).run(output,outputSha256,now,helperId).changes;
  return changed===1;
}

export function blockBusinessHelperAttempt(db:Database.Database,helperId:string,now:number){
  const changed=db.prepare(`UPDATE business_work_helper_attempts SET state='blocked',finishedAt=?
    WHERE helperId=? AND state='running'`).run(now,helperId).changes;
  return changed===1;
}
