import Database from "better-sqlite3";
import {expect,it} from "vitest";
import {currentFinderGrant,finderGrantSchema,issueFinderGrant,revokeFinderGrants} from "../commerce/finder-grants.js";

it("revokes only the affected Business grant and accepts a replacement only under its new Finder identity",()=>{
  const db=new Database(":memory:");
  try{
    db.exec(`CREATE TABLE discovery_jobs(
      businessId TEXT NOT NULL,sourceId TEXT NOT NULL,scopeKey TEXT NOT NULL,cursor TEXT,
      state TEXT NOT NULL,requestId TEXT NOT NULL);
      INSERT INTO discovery_jobs VALUES
        ('business-a','source-a','scope-a','cursor-a','received','request-a'),
        ('business-b','source-b','scope-b','cursor-b','received','request-b');`);
    finderGrantSchema(db);

    const old=issueFinderGrant(db,{businessId:"business-a",finderId:"finder-old",sourceId:"source-a",
      scopeKey:"scope-a",cursor:"cursor-a",requestId:"request-a",at:100});
    const independent=issueFinderGrant(db,{businessId:"business-b",finderId:"finder-b",sourceId:"source-b",
      scopeKey:"scope-b",cursor:"cursor-b",requestId:"request-b",at:100});
    expect(currentFinderGrant(db,old.id,"business-a","finder-old")?.id).toBe(old.id);
    expect(currentFinderGrant(db,independent.id,"business-b","finder-b")?.id).toBe(independent.id);

    revokeFinderGrants(db,"business-a");
    expect(currentFinderGrant(db,old.id,"business-a","finder-old")).toBeUndefined();
    expect(currentFinderGrant(db,old.id,"business-a","finder-new")).toBeUndefined();
    expect(currentFinderGrant(db,independent.id,"business-b","finder-b")?.id).toBe(independent.id);

    const replacement=issueFinderGrant(db,{businessId:"business-a",finderId:"finder-new",sourceId:"source-a",
      scopeKey:"scope-a",cursor:"cursor-a",requestId:"request-a",at:200});
    expect(replacement.id).not.toBe(old.id);
    expect(currentFinderGrant(db,old.id,"business-a","finder-old")).toBeUndefined();
    expect(currentFinderGrant(db,old.id,"business-a","finder-new")).toBeUndefined();
    expect(currentFinderGrant(db,replacement.id,"business-a","finder-old")).toBeUndefined();
    expect(currentFinderGrant(db,replacement.id,"business-a","finder-new")?.id).toBe(replacement.id);

    db.prepare("UPDATE discovery_jobs SET scopeKey='scope-revised',cursor='cursor-revised' WHERE businessId='business-a'").run();
    expect(currentFinderGrant(db,replacement.id,"business-a","finder-new")).toBeUndefined();
    expect(currentFinderGrant(db,independent.id,"business-b","finder-b")?.id).toBe(independent.id);
  }finally{db.close();}
});
