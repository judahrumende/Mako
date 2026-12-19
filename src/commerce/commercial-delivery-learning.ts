import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {operationStore} from "./commercial-mandate.js";
import {commercialDeliveryReferences,commercialDeliveryScopes} from "./commercial-funnel.js";
import {paidResult,serviceOrders,verifiedOutput} from "./service-orders.js";

type Evidence={paid:boolean;verified:boolean;transmitted:boolean;accepted:boolean;reversed:boolean};
const recipe="delivery-verification";
const body="For an approved service order, check the exact active settlement and verify the output against the accepted inputs. Record transmission separately from customer acceptance. Recheck settlement before release. Stop for review when evidence is missing or reversed. This guidance grants no payment or delivery authority.";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export function deliveryRecipeEligible(e:Evidence){
  return e.paid && e.verified && e.transmitted && e.accepted && !e.reversed;
}
// Fixed success, failure and replay cases exercise the same gate used on
// observed orders. Untrusted text can never become executable guidance.
export function testDeliveryRecipe(){
  const good={paid:true,verified:true,transmitted:true,accepted:true,reversed:false};
  return {success:deliveryRecipeEligible(good),
    failure:!deliveryRecipeEligible({...good,accepted:false}) &&
      !deliveryRecipeEligible({...good,reversed:true}) && !deliveryRecipeEligible({...good,verified:false}),
    replay:deliveryRecipeEligible(good)===deliveryRecipeEligible({...good})};
}
function initialize(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS commercial_delivery_lessons(
    version INTEGER PRIMARY KEY,businessId TEXT NOT NULL,managerId TEXT NOT NULL,
    recipe TEXT NOT NULL,body TEXT NOT NULL,evidence TEXT NOT NULL,tests TEXT NOT NULL,
    origin TEXT NOT NULL,author TEXT NOT NULL,scope TEXT NOT NULL,status TEXT NOT NULL,
    supersedes INTEGER,createdAt INTEGER NOT NULL,UNIQUE(businessId,managerId,recipe));
    CREATE TABLE IF NOT EXISTS commercial_delivery_lesson_reviews(
    id INTEGER PRIMARY KEY,version INTEGER NOT NULL,reviewer TEXT NOT NULL,
    decision TEXT NOT NULL,at INTEGER NOT NULL);`);
}
// Observe only verified, scoped order results. No customer content is copied.
export function refreshCommercialDeliveryLessons(now=Date.now()){
  let scopes:ReturnType<typeof commercialDeliveryScopes>;
  try{scopes=commercialDeliveryScopes();}catch{return;}
  const orders=new Map(serviceOrders().map(o=>[o.reference,o]));
  for(const scope of scopes){
    for(const reference of commercialDeliveryReferences(scope.businessId,scope.managerId,now)){
      const order=orders.get(reference);
      if(!order || !order.paid || !order.accepted || order.reversed || order.review || !order.transmittedAt)continue;
      let verified=false;
      try{paidResult(reference,(db,row)=>{verifiedOutput(db,row);verified=true;});}catch{continue;}
      if(!deliveryRecipeEligible({paid:order.paid,verified,transmitted:!!order.transmittedAt,
        accepted:order.accepted,reversed:order.reversed}))continue;
      const tests=testDeliveryRecipe();
      const evidence={
        context:"Approved service order and verified customer delivery",
        attemptedMethod:"Verify the paid output and record transmission and separate acceptance",
        observedResult:"Active settlement, verified output, transmission and acceptance confirmed",
        mistake:"A download alone cannot establish customer acceptance",
        correctedProcedure:body,evidence:hash(reference),
        applicability:"Approved service orders with independently recorded settlement and acceptance",
        counterexample:"A transmitted file without acceptance or with reversed payment is ineligible",
        confidence:"Verified against this scoped order and isolated gate tests"
      };
      operationStore(true,db=>{initialize(db);db.prepare(`INSERT OR IGNORE INTO commercial_delivery_lessons
        (businessId,managerId,recipe,body,evidence,tests,origin,author,scope,status,supersedes,createdAt)
        VALUES(?,?,?,?,?,?,?,?,?,'candidate',NULL,?)`).run(scope.businessId,scope.managerId,recipe,body,
        JSON.stringify(evidence),JSON.stringify(tests),"verified commercial order","commercial verifier",
        scope.businessId+":"+scope.managerId,now);});
      break;
    }
  }
}
type Lesson={version:number;businessId:string;managerId:string;recipe:string;body:string;evidence:string;
  tests:string;origin:string;author:string;scope:string;status:string;supersedes:number|null;createdAt:number};
export function commercialDeliveryLessons(businessId:string,managerId:string){
  try{return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='commercial_delivery_lessons'").get())return [];
    return db.prepare<[string,string],Lesson>("SELECT * FROM commercial_delivery_lessons WHERE businessId=? AND managerId=? ORDER BY version DESC")
      .all(businessId,managerId).map(row=>({...row,evidence:JSON.parse(row.evidence),tests:JSON.parse(row.tests),
        reviews:db.prepare("SELECT reviewer,decision,at FROM commercial_delivery_lesson_reviews WHERE version=? ORDER BY id").all(row.version)}));
  });}catch{return [];}
}
export function reviewCommercialDeliveryLesson(businessId:string,version:number,decision:string,confirmed:boolean){
  if(!confirmed || !["promote","reject","rollback"].includes(decision))throw Error("Confirm the lesson review.");
  const scope=commercialDeliveryScopes().find(s=>s.businessId===businessId);
  if(!scope)throw Error("Business scope unavailable.");
  return operationStore(true,db=>{initialize(db);return db.transaction(()=>{
    const row=db.prepare<[number,string,string],Lesson>("SELECT * FROM commercial_delivery_lessons WHERE version=? AND businessId=? AND managerId=?")
      .get(version,businessId,scope.managerId);
    if(!row || row.recipe!==recipe || row.body!==body || !Object.values(testDeliveryRecipe()).every(Boolean))throw Error("Review the current lesson.");
    if(decision==="rollback" ? row.status!=="active" : row.status!=="candidate")throw Error("Lesson status changed.");
    const status=decision==="promote"?"active":decision==="reject"?"rejected":"retired";
    db.prepare("UPDATE commercial_delivery_lessons SET status=? WHERE version=?").run(status,version);
    db.prepare("INSERT INTO commercial_delivery_lesson_reviews(version,reviewer,decision,at) VALUES(?,?,?,?)")
      .run(version,"owner",decision,Date.now());
    return {version,status};
  }).immediate();});
}
// Saved in the Manager's Job prompt when queued, which pins the version for
// replay. Only fixed reviewed instructions enter the prompt.
export function managerDeliveryLearningContext(businessId:string,managerId:string){
  const row=commercialDeliveryLessons(businessId,managerId).find(r=>r.status==="active" && r.recipe===recipe && r.body===body);
  return row?JSON.stringify({recipe,version:row.version,scope:row.scope,procedure:body}):"";
}
