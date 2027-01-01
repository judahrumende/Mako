import {finderAssignment} from "./customer-finder.js";
import type Database from "better-sqlite3";
import {agentDirectory} from "../fleet-paths.js";
import {loadAgent} from "../local-config.js";
import {approvedModelSpending} from "../inference/approved-model-spending.js";
import {remainingMonthlyAllowance} from "../state/provider-usage.js";
import {maxConcurrentWorkers} from "../dispatch-lock.js";
import {businessStackCatalogue} from "../skills/business-stack.js";
import {commercialMandate} from "./commercial-mandate.js";
import {recordCloneDecisionDenial,recordedCloneNotices} from "./clone-notices.js";
import {operationStore} from "./commercial-store.js";
import {cloneRequests,cloneTeams,discoverCloneRequests,type CloneRequest,type CloneReview} from "./clone-requests.js";
import {businessWorkMember,withCommercialJobs} from "./team-dispatch.js";
import {managedBudgetHeadroom,managedOriginAllocated,managedFundingAvailable} from "./managed-budget.js";

type Requests=typeof cloneRequests;
export type CloneAuthority={maximumCostNanos:number;availableCostNanos:number;slots:number;
  missing:string[];privateAccess:string[];pendingCovers?:boolean};
type Authority=(request:CloneRequest,db:Database.Database,now:number)=>CloneAuthority;
const reconcileFunding="Owner must reconcile the funded Manager allowance and protected reserve in Finance.";

// One approval represents one potential peer. The finance ledger remains the
// authority for final reservation. No credentials or spending limits are copied.
function currentAuthority(request:CloneRequest,db:Database.Database,now:number):CloneAuthority{
  const missing:string[]=[],privateAccess:string[]=[];
  const team=cloneTeams().find(t=>t.businessId===request.businessId);
  const role=businessStackCatalogue().roles.find(r=>r.role===request.role&&r.status==="approved"&&!r.retired);
  const review=role && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='business_stack_reviews'").get()
    ? db.prepare("SELECT status,digest FROM business_stack_reviews WHERE role=? AND revision=?").get(role.role,role.revision) as
      {status:string;digest:string}|undefined : undefined;
  if(review && (review.status!=="approved" || review.digest!==role?.digest))
    missing.push("A current reviewed role revision is required from the Manager.");
  if(!role)missing.push("A reviewed role revision is required from the Manager.");
  if(["business-manager","chief-of-staff"].includes(request.role))
    missing.push("Only specialist roles may be cloned.");
  // Baseline roles without a linked Agent run on the Manager's scoped
  // workspace. Their stable role identity is sufficient for a staffing
  // request only while the current Manager and baseline remain authorized.
  const baseline=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='baseline_assignments'").get()
    ? db.prepare<[string,string,string,string]>(`SELECT 1 FROM baseline_assignments
      WHERE businessId=? AND managerId=? AND agentId=? AND role=?
        AND linkedAgentId IS NULL AND paused=0 AND resolution IS NULL`)
      .get(request.businessId,team?.managerId??"",request.requesterId,request.role) : undefined;
  const logicalBaseline=!!baseline && !!team && businessWorkMember(request.businessId,team.managerId) &&
    (request.role!=="customer-finder" || finderAssignment(request.businessId)?.status==="active");
  if(!logicalBaseline && !businessWorkMember(request.businessId,request.requesterId))
    missing.push("The source must be an independently eligible Agent of this Business.");
  if(role && request.roleFingerprint!==role.revision+":"+role.digest)
    missing.push("The Manager must review the current source role revision.");
  if(!logicalBaseline){
    if(role && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='business_stack_bindings'").get()){
      const binding=db.prepare("SELECT role,revision,digest FROM business_stack_bindings WHERE agent=?")
        .get(request.requesterId) as {role:string;revision:string;digest:string}|undefined;
      if(!binding || binding.role!==role.role || binding.revision!==role.revision || binding.digest!==role.digest)
        missing.push("The Manager must reconcile the Agent's reviewed role binding.");
    }else if(role)missing.push("The Manager must bind the reviewed source role.");
  }
  const outstanding=(db.prepare("SELECT body FROM clone_requests WHERE id<>? AND state IN ('approved','provisioning','blocked')")
    .all(request.id) as {body:string}[]).map(p=>JSON.parse(p.body) as CloneRequest);
  const sameRole=outstanding.filter(r=>r.businessId===request.businessId&&r.role===request.role).length;
  // An outstanding peer is a promise against this role's capacity. Use its
  // full possible availability when deciding whether another is necessary.
  const pendingCovers=sameRole>0 && (request.evidence.provenWindows??request.evidence.windows).every(w=>
    w.gapMs<=sameRole*Math.max(0,w.deadline-now));
  if(role?.capabilities.some(c=>!["read_file","preview_service_quote"].includes(c)))
    privateAccess.push("Owner authorization for the role's private account is required.");
  let maximumCostNanos=0,availableCostNanos=0;
  try{
    const config=loadAgent(agentDirectory(team!.managerId));
    const model=approvedModelSpending(config).monetary;
    if(model?.provider!=="openai"||!model.automatic||!model.budget.approvedPlanLimitNanos)
      throw Error("No approved API allowance");
    const remaining=withCommercialJobs(team!.managerId,(_,agentDb)=>remainingMonthlyAllowance(agentDb,model.budget),true);
    maximumCostNanos=model.budget.maxRequestNanos;
    if(maximumCostNanos<10_000_000 || maximumCostNanos%10_000_000!==0)
      missing.push("The approved allowance must cover a whole-cent peer commitment.");
    if(!managedFundingAvailable(team!.managerId,model.budget.approvedPlanLimitNanos,now))
      missing.push(reconcileFunding);
    else{
      const headroom=managedBudgetHeadroom(db,team!.managerId,request.id);
      availableCostNanos=Math.min(remaining,headroom??Infinity);
      // Published and pending managed allocations are already in the shared
      // budget. Count only approvals that have yet to receive an allocation.
      const held=outstanding.filter(r=>!managedOriginAllocated(db,r.id))
        .reduce((n,r)=>n+(r.maximumCostNanos??0),0);
      availableCostNanos=Math.max(0,availableCostNanos-held);
    }
  }catch{missing.push("Owner must restore the approved funded API allowance.");}
  const pending=outstanding.length;
  const peers=team?.agentIds.filter(id=>team.roles?.[id]===request.role).length??0;
  return {maximumCostNanos,availableCostNanos,slots:Math.max(0,maxConcurrentWorkers-peers-pending),missing,privateAccess,pendingCovers};
}

export {currentAuthority as cloneDecisionAuthority};

export function createCloneDecisions(requests:Requests=cloneRequests,authority:Authority=currentAuthority,teams=cloneTeams){
  function decideRequest(manager:string,business:string,id:string,now:number,recordDeniedAttempt:boolean){
    const team=requests.teamFor(business);
    if(manager!==team.managerId)throw Error("Manager required");
    let request:CloneRequest;
    try{request=requests.read(manager,business,id);}
    catch(error){
      if(error instanceof Error && error.message==="Clone request access denied"){
        if(recordDeniedAttempt)recordCloneDecisionDenial(business,now);
        throw Error("Clone request is unavailable in this Business.");
      }
      throw error;
    }
    if(request.state!=="requested")return request;
    try{
      return requests.decide(manager,business,id,now,"automatic",(r,e,db)=>{
        const live=authority(r,db,now);
        const chosen=e.recommendation==="clone" && !live.missing.length && !live.privateAccess.length &&
          !live.pendingCovers && live.slots>=1 && live.maximumCostNanos>0 && live.availableCostNanos>=live.maximumCostNanos
          ? "approved" : "declined";
        const review:CloneReview={
          reassignment:e.windows.some(w=>w.requesterGapMs>0 && w.gapMs===0)
            ?"Existing peers can take eligible work.":"The recorded compatible capacity cannot cover all due work.",
          rescheduling:"Review the recorded deadlines with the Manager; no later deadline is authorized yet.",
          hiring:"The requested role already covers this work. Hire a different role only for a demonstrated capability gap.",
          blocker:e.blockers.length?e.blockers.map(b=>b.reason).join(", "):"No shared blocker in the independent work.",
          improvement:"One peer could reduce the recorded capacity gap by up to "+r.expectedGain.milliseconds+" ms.",
          roleFingerprint:r.roleFingerprint
        };
        const unmet=[...live.missing,...live.privateAccess];
        if(live.pendingCovers)unmet.push("An approved addition already covers the potential shortfall.");
        if(live.slots<1)unmet.push("Manager must wait for concurrent capacity.");
        if(live.maximumCostNanos<=0||live.availableCostNanos<live.maximumCostNanos)
          unmet.push("Owner must provide sufficient approved funding.");
        if(unmet.length)review.requirement={owner:unmet.some(v=>v.startsWith("Owner"))?"Owner":"Manager",
          reason:unmet.join(" "),...(live.missing.includes(reconcileFunding)?{code:"funding-reconciliation" as const}:{})};
        if(chosen==="approved"){
          if(unmet.length || e.recommendation!=="clone")throw Error("Authority changed; retry review.");
          return {reason:"One peer can divide independent work within current authority.",expiresAt:now+3600000,
            maximumCostNanos:live.maximumCostNanos,review};
        }
        return {reason:unmet.join(" ")||"A peer cannot safely divide the current work.",review,
          alternative:unmet.length?"Resolve the stated requirement before provisioning.":
            e.blockers.length?"Resolve the recorded blocker.":"Reassign eligible work or review deadlines.",
          reconsiderWhen:"Review when the blocker, available authority or independent workload changes."};
      });
    }catch(error){
      // A competing decision may have committed after the preliminary read.
      const saved=requests.read(manager,business,id);
      if(saved.state==="approved"||saved.state==="declined"||saved.state==="superseded")return saved;
      throw error;
    }
  }
  function decide(manager:string,business:string,id:string,now:number){
    return decideRequest(manager,business,id,now,true);
  }
  function reconcile(now:number){
    if(requests===cloneRequests && teams===cloneTeams)discoverCloneRequests(now);
    requests.reconcile(now);
    for(const team of teams()){
      // A Finance-blocked automatic review may be reconsidered once the
      // recorded requirement is satisfied. Submission preserves the old
      // decision and checks current authority under the request write lock.
      const history=requests.listForManager(team.managerId,team.businessId);
      const reconsidered=new Set(history.map(r=>r.reconsideredFrom).filter(Boolean));
      for(const prior of history){
        if(prior.state!=="declined" || reconsidered.has(prior.id))continue;
        const decision=prior.decision, review=decision?.review, requirement=review?.requirement;
        // Older automatic reviews recorded the structured review and its
        // funding requirement before the code was added. Manual declines
        // have no such review.
        const legacyFunding=!!review && !requirement?.code && !!prior.roleFingerprint &&
          review.roleFingerprint===prior.roleFingerprint &&
          requirement?.reason.split(/(?<=\.) /).includes(reconcileFunding);
        if(decision?.approverId!==prior.managerId || decision.revision!==prior.revision ||
          decision.sourceRole!==prior.role || requirement?.owner!=="Owner" ||
          (requirement.code!=="funding-reconciliation" && !legacyFunding))continue;
        try{
          const submitted=requests.submit(prior.requesterId,{businessId:team.businessId,requesterId:prior.requesterId,role:prior.role},now,
            (r,db,current)=>{
              if(r.id!==prior.id)return false;
              const live=authority({...r,evidence:current},db,now);
              return !live.missing.length && !live.privateAccess.length && !live.pendingCovers &&
                live.slots>=1 && live.maximumCostNanos>0 && live.availableCostNanos>=live.maximumCostNanos;
            });
          if(submitted && !history.some(r=>r.id===submitted.id))history.push(submitted);
        }catch{/* Unavailable authority cannot authorize reconsideration. */}
      }
      for(const request of history){
        if(request.state==="approved" && (request.decision?.expiresAt??Infinity)<=now){
          try{requests.releaseApproval(team.managerId,team.businessId,request.id,now);}catch{}
        }else if(request.state==="requested"){
          try{decideRequest(team.managerId,team.businessId,request.id,now,false);}catch{/* Retry after evidence or authority changes. */}
        }
      }
    }
  }
  function notifications(actor:string,business:string){
    const team=requests.teamFor(business);
    if(actor!==team.managerId&&!team.agentIds.includes(actor))throw Error("Clone request access denied");
    return recordedCloneNotices(actor,team.managerId,business);
  }
  function context(memberId:string,managerId:string){
    const team=teams().find(t=>t.managerId===managerId);
    if(!team || memberId!==managerId && !team.agentIds.includes(memberId))return "";
    const notices=notifications(memberId,team.businessId);
    return notices.length?JSON.stringify(notices.slice(-5)):"";
  }
  return {decide,reconcile,notifications,context};
}
export const cloneDecisions=createCloneDecisions();
