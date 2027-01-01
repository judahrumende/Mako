import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {existsSync,lstatSync} from "node:fs";
import {join} from "node:path";
import {agentDirectory,fleetDirectory} from "../fleet-paths.js";
import {fleetPaused} from "../state/fleet-state.js";
import {operationStore} from "./commercial-store.js";
import {commercialEnabled,commercialMandate} from "./commercial-mandate.js";
import {teamRoster} from "./team-dispatch.js";
import {businessStackCatalogue} from "../skills/business-stack.js";
import {baselineTeamEligibility} from "./baseline-roster.js";
import {createWorkloadEvidence,type WorkloadTeam,type WorkloadScope} from "./workload-evidence.js";
import type {WorkloadAssessment} from "./workload-assessment.js";
import {releaseUnusedManagedAllocation} from "./managed-budget.js";

export type CloneReview={reassignment:string;rescheduling:string;hiring:string;blocker:string;
  requirement?:{owner:"Owner"|"Manager";reason:string;code?:"funding-reconciliation"};improvement:string;roleFingerprint?:string};
export type CloneTeam=WorkloadTeam & {generation:number;memberIds?:string[];pausedAgentIds?:string[]};
export type CloneState="requested"|"approved"|"declined"|"provisioning"|"blocked"|"active"|"cancelled"|"withdrawn"|"superseded"|"expired";
export type CloneRequest={
  id:string;businessId:string;role:string;requesterId:string;originalManagerId:string;managerId:string;
  managerGeneration:number;mandateRevision?:number;roleFingerprint?:string;revision:string;evidence:WorkloadAssessment;contributors:string[];
  state:CloneState;createdAt:number;updatedAt:number;reviewAt:number;
  expectedGain:{milliseconds:number;units:number|null};maximumCostNanos:number|null;
  costUncertainty:string|null;reason:string;alternative?:string;reconsiderWhen?:string;
  peerId?:string;
  reconsideredFrom?:string;
  decision?:{approverId:string;at:number;expiresAt:number|null;maximumCostNanos:number|null;
    revision:string;sourceRole:string;review?:CloneReview};
};
const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const validTime=(n:number)=>Number.isSafeInteger(n)&&n>0;
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS clone_requests(
    id TEXT PRIMARY KEY,business TEXT NOT NULL,role TEXT NOT NULL,material TEXT NOT NULL,
    state TEXT NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS clone_request_scope ON clone_requests(business,role,state);
    CREATE TABLE IF NOT EXISTS clone_request_events(
      seq INTEGER PRIMARY KEY,request TEXT NOT NULL,at INTEGER NOT NULL,state TEXT NOT NULL,body TEXT NOT NULL);`);
}
function save(db:Database.Database,r:CloneRequest,material:string){
  db.prepare(`INSERT INTO clone_requests VALUES(?,?,?,?,?,?) ON CONFLICT(id)
    DO UPDATE SET state=excluded.state,body=excluded.body,material=excluded.material`)
    .run(r.id,r.businessId,r.role,material,r.state,JSON.stringify(r));
  db.prepare("INSERT INTO clone_request_events(request,at,state,body) VALUES(?,?,?,?)")
    .run(r.id,r.updatedAt,r.state,JSON.stringify(r));
}
function rows(db:Database.Database,business:string,role?:string):CloneRequest[]{
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='clone_requests'").get())return [];
  return (db.prepare("SELECT body FROM clone_requests WHERE business=? AND (? IS NULL OR role=?) ORDER BY rowid")
    .all(business,role??null,role??null) as {body:string}[]).map(r=>JSON.parse(r.body) as CloneRequest);
}
function material(e:WorkloadAssessment){
  return hash([e.revision,e.independent,e.blockers,e.windows.map(w=>[w.deadline,w.units,w.requiredMs,w.unknown]),e.missing]);
}

// Logical baseline roles execute on the Manager's scoped queue. Physical peers
// must still be confirmed Team members with a reviewed Business Stack binding.
export function cloneTeams():CloneTeam[]{
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return [];
  const roster=teamRoster();
  return operationStore(false,db=>{
    const has=(name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
    if(!has("ventures"))return [];
    const ventures=db.prepare("SELECT id,key,managerId,generation FROM ventures WHERE state!='retired'").all() as {id:string;key:string;managerId:string;generation:number}[];
    return ventures.flatMap(v=>{
      const team=roster.find(t=>t.businessId===v.key && t.managerId===v.managerId);
      if(!team)return [];
      const assignments=has("baseline_assignments")
        ? db.prepare("SELECT role,agentId,linkedAgentId FROM baseline_assignments WHERE businessId=? AND managerId=? AND paused=0 AND resolution IS NULL")
          .all(v.id,v.managerId) as {role:string;agentId:string;linkedAgentId:string|null}[] : [];
      const roles:Record<string,string>={}, stores:Record<string,string>={};
      for(const a of assignments){
        if(a.linkedAgentId && !team.agentIds.includes(a.linkedAgentId))continue;
        if(a.agentId===v.managerId||a.agentId==="chief-of-staff")continue;
        roles[a.agentId]=a.role;stores[a.agentId]=a.linkedAgentId??v.managerId;
      }
      if(has("business_stack_bindings")){
        const bindings=db.prepare("SELECT agent,role FROM business_stack_bindings WHERE business IN (?,?)")
          .all(v.id,v.key) as {agent:string;role:string}[];
        for(const b of bindings)if(team.agentIds.includes(b.agent)&&b.agent!==v.managerId&&b.agent!=="chief-of-staff"){
          roles[b.agent]=b.role;stores[b.agent]=b.agent;
        }
      }
      // Temporary pauses keep the request pending; only the requester can be paused here.
      const pausedAgentIds=(has("baseline_assignments")
        ? db.prepare("SELECT agentId,linkedAgentId FROM baseline_assignments WHERE businessId=? AND managerId=? AND paused=1 AND resolution IS NULL")
          .all(v.id,v.managerId) as {agentId:string;linkedAgentId:string|null}[] : [])
        .filter(a=>(!a.linkedAgentId || team.agentIds.includes(a.linkedAgentId)) && a.agentId!==v.managerId && a.agentId!=="chief-of-staff")
        .flatMap(a=>a.linkedAgentId?[a.agentId,a.linkedAgentId]:[a.agentId]);
      const memberIds=[...new Set([...team.agentIds,...assignments
        .filter(a=>a.linkedAgentId===null && a.agentId!==v.managerId && a.agentId!=="chief-of-staff")
        .map(a=>a.agentId)])];
      return [{businessId:v.id,managerId:v.managerId,generation:v.generation,memberIds,pausedAgentIds,
        agentIds:Object.keys(roles),roles,stores}];
    });
  });
}
type StoredTeam=CloneTeam & {stores?:Record<string,string>};
export const cloneWorkload=createWorkloadEvidence(cloneTeams,(team,id)=>(team as StoredTeam).stores?.[id]??id);

type Evidence=ReturnType<typeof createWorkloadEvidence>;
export function createCloneRequests(resolve:()=>CloneTeam[]=cloneTeams,evidence:Evidence=cloneWorkload,
  mayRequest:(team:CloneTeam)=>boolean=team=>!fleetPaused() && commercialEnabled() && baselineTeamEligibility().some(t=>t.businessId===team.businessId && t.eligible)){
  function teamFor(business:string){
    const team=resolve().find(t=>t.businessId===business);
    if(!team)throw Error("Business access denied");
    return team;
  }
  function access(actor:string,business:string){
    const t=teamFor(business);
    if(actor!==t.managerId && !t.agentIds.includes(actor))throw Error("Clone request access denied");
    return t;
  }
  function submit(actor:string,scope:WorkloadScope,now:number,
    reconsider?:(prior:CloneRequest,db:Database.Database,current:WorkloadAssessment)=>boolean):CloneRequest|undefined{
    if(!validTime(now))throw Error("Invalid request time");
    const team=access(actor,scope.businessId);
    if(actor!==scope.requesterId || actor===team.managerId || actor==="chief-of-staff" ||
      !team.roles || team.roles[actor]!==scope.role)throw Error("Specialist required");
    if(team.pausedAgentIds?.includes(actor))throw Error("Requester is paused");
    if(!mayRequest(team))throw Error("Business staffing is paused or unfunded");
    const e=evidence.read(actor,scope,now);
    if(e.recommendation!=="clone" && e.recommendation!=="review-growth")return undefined;
    const key=material(e);
    return operationStore(true,db=>db.transaction(()=>{
      schema(db);
      const current=teamFor(scope.businessId);
      if(actor!==scope.requesterId || actor===current.managerId || !current.roles ||
        !current.agentIds.includes(actor) || current.roles[actor]!==scope.role)
        throw Error("Specialist required");
      if(current.managerId!==team.managerId || current.generation!==team.generation)
        throw Error("Business staffing authority changed");
      if(current.pausedAgentIds?.includes(actor))throw Error("Requester is paused");
      if(!mayRequest(current))throw Error("Business staffing is paused or unfunded");
      const currentEvidence=evidence.read(actor,scope,now,db);
      if(currentEvidence.revision!==e.revision || material(currentEvidence)!==key ||
        currentEvidence.recommendation!=="clone" && currentEvidence.recommendation!=="review-growth")
        throw Error("Workload changed before request admission");
      const all=rows(db,scope.businessId,scope.role);
      const overlaps=(r:CloneRequest)=>r.evidence.independent.some(id=>e.independent.includes(id));
      let prior=all.find(r=>overlaps(r) && ["requested","approved","provisioning","blocked"].includes(r.state));
      if(prior?.state==="requested" && prior.requesterId===actor &&
        prior.managerId===team.managerId && prior.managerGeneration===team.generation &&
        db.prepare("SELECT material FROM clone_requests WHERE id=?").pluck().get(prior.id)!==key){
        prior.state="superseded";prior.reason="The scoped workload changed before a decision.";prior.updatedAt=now;
        const old=db.prepare("SELECT material FROM clone_requests WHERE id=?").pluck().get(prior.id) as string;
        save(db,prior,old);prior=undefined;
      }
      if(prior){
        if(prior.managerId!==team.managerId||prior.managerGeneration!==team.generation)
          throw Error("Manager handover requires review");
        if(!prior.contributors.includes(actor)){
          prior.contributors.push(actor);prior.updatedAt=now;
          const old=db.prepare("SELECT material FROM clone_requests WHERE id=?").pluck().get(prior.id) as string;
          save(db,prior,old);
        }
        return prior;
      }
      const terminal=all.filter(r=>overlaps(r)&&["declined","withdrawn","superseded","cancelled","expired","active"].includes(r.state)&&
        db.prepare("SELECT material FROM clone_requests WHERE id=?").pluck().get(r.id)===key).at(-1);
      if(terminal){
        const role=businessStackCatalogue().roles.find(r=>r.role===scope.role&&r.status==="approved"&&!r.retired);
        const fingerprint=role?role.revision+":"+role.digest:undefined;
        if(!reconsider || terminal.state!=="declined" || terminal.requesterId!==actor ||
          terminal.managerId!==team.managerId || terminal.managerGeneration!==team.generation ||
          terminal.mandateRevision!==commercialMandate()?.revision || terminal.roleFingerprint!==fingerprint)return undefined;
        const current=evidence.read(actor,scope,now,db);
        if(current.revision!==e.revision || !reconsider(structuredClone(terminal),db,current))return undefined;
      }
      const decisionWindows=e.provenWindows??e.windows;
      const gap=decisionWindows.reduce((best,w)=>w.gapMs>best.gapMs?w:best,{gapMs:0,gapUnits:null as number|null});
      const id="clone-"+hash([scope.businessId,scope.role,key,team.managerId,team.generation,all.length]).slice(0,32);
      const r:CloneRequest={id,businessId:scope.businessId,role:scope.role,requesterId:actor,
        originalManagerId:team.managerId,managerId:team.managerId,managerGeneration:team.generation,
        mandateRevision:commercialMandate()?.revision,
        roleFingerprint:(()=>{const role=businessStackCatalogue().roles.find(r=>r.role===scope.role&&r.status==="approved"&&!r.retired);
          return role?role.revision+":"+role.digest:undefined;})(),
        revision:e.revision,evidence:e,contributors:[actor],state:"requested",createdAt:now,updatedAt:now,
        reviewAt:decisionWindows.find(w=>w.gapMs>0)?.deadline??now+86400000,
        expectedGain:{milliseconds:gap.gapMs,units:gap.gapUnits},maximumCostNanos:null,
        costUncertainty:"Incremental commitment requires funding review.",reason:e.reason};
      if(terminal)r.reconsideredFrom=terminal.id;
      save(db,r,key);return r;
    }).immediate());
  }
  function read(actor:string,business:string,id:string){
    const t=access(actor,business);
    return operationStore(false,db=>{
      const r=rows(db,business).find(r=>r.id===id);
      if(!r || (actor!==t.managerId&&!r.contributors.includes(actor)))throw Error("Clone request access denied");
      return r;
    });
  }
  function listForManager(actor:string,business:string){
    const t=access(actor,business);
    if(actor!==t.managerId)throw Error("Manager required");
    return operationStore(false,db=>rows(db,business));
  }
  function decline(actor:string,business:string,id:string,alternative:string,reconsiderWhen:string,now:number){
    return decide(actor,business,id,now,"declined",()=>({
      reason:"Manager declined additional capacity.",alternative,reconsiderWhen
    }));
  }
  // The evaluator can inspect pending commitments under the same operation-store
  // write lock. It cannot change the request identity or its recorded evidence.
  function decide(actor:string,business:string,id:string,now:number,outcome:"approved"|"declined"|"automatic",
    evaluate:(request:Readonly<CloneRequest>,assessment:WorkloadAssessment,db:Database.Database)=>(
      {reason:string;expiresAt:number;maximumCostNanos:number;review?:CloneReview} |
      {reason:string;alternative:string;reconsiderWhen:string;review?:CloneReview}
    )){
    const t=access(actor,business);
    if(actor!==t.managerId||!validTime(now)||!mayRequest(t))throw Error("Current funded Manager required");
    const prior=operationStore(false,db=>rows(db,business).find(r=>r.id===id));
    if(!prior||prior.managerId!==actor||prior.managerGeneration!==t.generation)throw Error("Stale Manager");
    if(prior.state===outcome || outcome==="automatic" && ["approved","declined"].includes(prior.state))return prior;
    if(prior.state!=="requested")throw Error("Request already decided");
    const result=operationStore(true,db=>db.transaction(()=>{
      schema(db);
      const r=rows(db,business).find(r=>r.id===id);
      const current=teamFor(business);
      if(!r||!mayRequest(current)||current.managerId!==actor||current.generation!==t.generation||
        r.managerId!==actor||r.managerGeneration!==t.generation)throw Error("Stale Manager");
      if(r.state===outcome || outcome==="automatic" && ["approved","declined"].includes(r.state))return {request:r};
      if(r.state!=="requested")throw Error("Request already decided");
      const key=db.prepare("SELECT material FROM clone_requests WHERE id=?").pluck().get(id) as string;
      if(current.pausedAgentIds?.includes(r.requesterId))throw Error("Requester is paused; request remains pending");
      const isMember=(current.memberIds??current.agentIds).includes(r.requesterId);
      const hasRole=current.agentIds.includes(r.requesterId) && current.roles?.[r.requesterId]===r.role;
      if(!isMember || !hasRole){
        r.state="superseded";
        r.reason=!isMember
          ?"The requester is no longer a member of this Business."
          :current.agentIds.includes(r.requesterId)
            ?"The requester no longer holds the requested specialist role."
            :"The requester is still a member, but the reviewed specialist role binding is missing.";
        r.alternative="Review current Business membership and the approved role binding before creating a new request.";
        r.reconsiderWhen="Reconsider after the requester is a current eligible specialist in this Business.";
        r.updatedAt=now;
        save(db,r,key);
        return {error:"Requester authority changed; request superseded"};
      }
      const e=evidence.read(actor,{businessId:business,requesterId:r.requesterId,role:r.role},now,db);
      const role=businessStackCatalogue().roles.find(role=>role.role===r.role&&role.status==="approved"&&!role.retired);
      const fingerprint=role?role.revision+":"+role.digest:undefined;
      if(r.roleFingerprint!==fingerprint || r.mandateRevision!==commercialMandate()?.revision || r.revision!==prior.revision||e.revision!==r.revision||
        (e.recommendation!=="clone"&&e.recommendation!=="review-growth")){
        r.state="superseded";r.reason=r.mandateRevision!==commercialMandate()?.revision
          ?"The operating mandate changed before the Manager decision."
          :r.roleFingerprint!==fingerprint?"The reviewed role changed before the Manager decision."
          :"Workload changed before the Manager decision. "+e.reason;
        r.updatedAt=now;
        r.alternative=e.recommendation==="block"?"Resolve the recorded blocker before assigning more Agents.":
          e.recommendation==="reuse"?"Reassign eligible unclaimed work to existing peers.":"Review the current queue and deadlines.";
        r.reconsiderWhen="Reconsider when independent work exceeds current compatible capacity.";
        save(db,r,key);return {error:"Workload changed; request superseded"};
      }
      const decision=evaluate(structuredClone(r),structuredClone(e),db);
      if(!decision.reason.trim())throw Error("Decision reason required");
      const resolved=outcome==="automatic"?("expiresAt" in decision?"approved":"declined"):outcome;
      if(resolved==="approved"){
        if(!("expiresAt" in decision)||!Number.isSafeInteger(decision.expiresAt)||decision.expiresAt<=now||
          !Number.isSafeInteger(decision.maximumCostNanos)||decision.maximumCostNanos<=0)throw Error("Invalid approval");
        r.maximumCostNanos=decision.maximumCostNanos;
        r.decision={approverId:actor,at:now,expiresAt:decision.expiresAt,maximumCostNanos:decision.maximumCostNanos,
          revision:r.revision,sourceRole:r.role,review:decision.review};
      }else{
        if(!("alternative" in decision)||!decision.alternative.trim()||!decision.reconsiderWhen.trim())
          throw Error("Decline requires an alternative and reconsideration condition");
        r.alternative=decision.alternative;r.reconsiderWhen=decision.reconsiderWhen;
        r.decision={approverId:actor,at:now,expiresAt:null,maximumCostNanos:null,
          revision:r.revision,sourceRole:r.role,review:decision.review};
      }
      r.state=resolved;r.reason=decision.reason;r.updatedAt=now;
      save(db,r,key);return {request:r};
    }).immediate());
    if(result.error)throw Error(result.error);
    return result.request!;
  }
  function refreshAuthority(actor:string,business:string,id:string,now:number){
    const t=access(actor,business);
    if(actor!==t.managerId||!validTime(now)||!mayRequest(t))
      throw Error("Current funded Manager required");
    const prior=operationStore(false,db=>rows(db,business).find(r=>r.id===id));
    if(!prior||prior.state!=="requested"||t.roles?.[prior.requesterId]!==prior.role)throw Error("Request unavailable for handover");
    if(t.pausedAgentIds?.includes(prior.requesterId))throw Error("Requester is paused; request remains pending");
    const e=evidence.read(actor,{businessId:business,requesterId:prior.requesterId,role:prior.role},now);
    if(e.recommendation!=="clone"&&e.recommendation!=="review-growth")throw Error("Workload no longer supports a clone");
    return operationStore(true,db=>db.transaction(()=>{
      schema(db);
      const r=rows(db,business).find(r=>r.id===id);
      const current=teamFor(business);
      if(!r||r.state!=="requested"||r.revision!==prior.revision||current.managerId!==actor||
        current.generation!==t.generation||current.roles?.[r.requesterId]!==r.role||
        current.pausedAgentIds?.includes(r.requesterId))throw Error("Stale handover");
      r.managerId=actor;r.managerGeneration=t.generation;
      const role=businessStackCatalogue().roles.find(role=>role.role===r.role&&role.status==="approved"&&!role.retired);
      r.roleFingerprint=role?role.revision+":"+role.digest:undefined;
      r.mandateRevision=commercialMandate()?.revision;r.revision=e.revision;r.evidence=e;
      r.updatedAt=now;r.reason="Current Manager revalidated the request after handover. "+e.reason;
      save(db,r,material(e));return r;
    }).immediate());
  }
  function reconcile(now:number){
    if(!validTime(now))return;
    const teams=resolve();
    for(const team of teams){
      if(!mayRequest(team))continue;
      const scopes=operationStore(false,db=>{
        const saved=db.prepare("SELECT 1 FROM sqlite_master WHERE name='workload_plans'").get()
          ? db.prepare("SELECT requester,role FROM workload_plans WHERE business=?")
            .all(team.businessId) as {requester:string;role:string}[] : [];
        const queue=db.prepare("SELECT 1 FROM sqlite_master WHERE name='business_work'").get()
          ? team.agentIds.flatMap(requester=>team.roles?.[requester]?[{requester,role:team.roles[requester]}]:[]) : [];
        return [...saved,...queue.filter(q=>!saved.some(s=>s.requester===q.requester&&s.role===q.role))];
      });
      for(const s of scopes){
        // A paused requester's request is neither raised nor withdrawn until resume.
        if(team.roles?.[s.requester]!==s.role || team.pausedAgentIds?.includes(s.requester))continue;
        const scope={businessId:team.businessId,requesterId:s.requester,role:s.role};
        try{
          const e=evidence.read(s.requester,scope,now);
          if(e.recommendation==="clone"||e.recommendation==="review-growth")submit(s.requester,scope,now);
          else operationStore(true,db=>db.transaction(()=>{
            schema(db);
            for(const r of rows(db,team.businessId,s.role)){
              if(r.state!=="requested"||r.requesterId!==s.requester)continue;
              r.state="withdrawn";r.reason="Current workload no longer supports a clone. "+e.reason;r.updatedAt=now;
              const key=db.prepare("SELECT material FROM clone_requests WHERE id=?").pluck().get(r.id) as string;
              save(db,r,key);
            }
          }).immediate());
        }catch{/* Unavailable evidence cannot authorize a request. */}
      }
    }
  }
  // Only an unused approval may be released here. Provisioning and blocked
  // records may have an external commitment and require their own reconciliation.
  function releaseApproval(actor:string,business:string,id:string,now:number,cancel=false){
    const t=access(actor,business);
    if(actor!==t.managerId||!validTime(now))throw Error("Current Manager required");
    return operationStore(true,db=>db.transaction(()=>{
      schema(db);
      const r=rows(db,business).find(r=>r.id===id);
      if(!r||r.managerId!==actor||r.managerGeneration!==t.generation)throw Error("Stale Manager");
      if(r.state===(cancel?"cancelled":"expired"))return r;
      if(r.state!=="approved"||!r.decision||(!cancel&&(r.decision.expiresAt??Infinity)>now))
        throw Error("Approval is not releasable");
      r.state=cancel?"cancelled":"expired";r.updatedAt=now;
      r.reason=cancel?"Manager cancelled the unused approval.":"Unused approval expired.";
      r.alternative="Continue existing assignments without a new peer.";
      r.reconsiderWhen="Review current workload and authority before a new request.";
      const key=db.prepare("SELECT material FROM clone_requests WHERE id=?").pluck().get(id) as string;
      save(db,r,key);return r;
    }).immediate());
  }
  // A publication may be acknowledged after the authority that started it
  // changed. Record the outcome against its original identity in either case.
  function provisioningState(actor:string,business:string,id:string,peerId:string,now:number,
    state:"provisioning"|"blocked"|"active",reason:string,invalidateConfirmed=false){
    const team=access(actor,business);
    if(actor!==team.managerId||!validTime(now)||!peerId||!reason.trim())throw Error("Current Manager required");
    return operationStore(true,db=>db.transaction(()=>{
      schema(db);
      const r=rows(db,business).find(r=>r.id===id);
      if(!r || !r.decision?.maximumCostNanos || r.peerId && r.peerId!==peerId ||
        !["approved","provisioning","blocked","active"].includes(r.state))throw Error("Invalid clone transition");
      if(state==="provisioning" && teamFor(business).pausedAgentIds?.includes(r.requesterId))throw Error("Requester is paused; provisioning waits for resume");
      if(r.state==="active" && !(state==="blocked" && invalidateConfirmed))return r;
      if(state==="provisioning" && (r.managerId!==actor||r.managerGeneration!==team.generation))
        throw Error("Stale Manager");
      if(r.state===state && r.reason===reason)return r;
      r.peerId=peerId;r.state=state;r.reason=reason;r.updatedAt=now;
      const key=db.prepare("SELECT material FROM clone_requests WHERE id=?").pluck().get(id) as string;
      save(db,r,key);return r;
    }).immediate());
  }
  // Called while holding the shared publication lock. The absent workspace,
  // non-active intent and absence of spending are all required to release.
  function expireUnpublished(actor:string,business:string,id:string,peerId:string,now:number){
    const team=access(actor,business);
    if(actor!==team.managerId||!validTime(now))throw Error("Current Manager required");
    return operationStore(true,db=>db.transaction(()=>{
      const r=rows(db,business).find(r=>r.id===id);
      if(!r || r.managerId!==actor || r.managerGeneration!==team.generation ||
        !["provisioning","blocked"].includes(r.state) || r.peerId!==peerId ||
        !r.decision?.expiresAt || r.decision.expiresAt>now)throw Error("Clone is not releasable.");
      if(lstatSync(agentDirectory(peerId),{throwIfNoEntry:false}))throw Error("Publication requires review.");
      if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_agents'").get()){
        const peer=db.prepare("SELECT origin,state FROM managed_agents WHERE id=?").get(peerId) as
          {origin:string;state:string}|undefined;
        if(peer && (peer.origin!==id || peer.state==="active"))throw Error("Publication requires review.");
        if(peer){
          releaseUnusedManagedAllocation(db,peerId);
          db.prepare("UPDATE managed_agents SET state='blocked',reason=? WHERE id=?")
            .run("Unused approval expired before publication.",peerId);
        }
      }
      r.state="expired";r.updatedAt=now;r.reason="Unused approval expired before publication.";
      r.alternative="Continue existing assignments.";
      r.reconsiderWhen="Review current workload and funding before a new request.";
      const key=db.prepare("SELECT material FROM clone_requests WHERE id=?").pluck().get(id) as string;
      save(db,r,key);return r;
    }).immediate());
  }
  return {submit,read,listForManager,decline,decide,refreshAuthority,reconcile,releaseApproval,
    provisioningState,expireUnpublished,teamFor,access};
}
export const cloneRequests=createCloneRequests();
export function reconcileCloneRequests(now:number){
  if(!baselineTeamEligibility().some(t=>t.eligible))return;
  cloneRequests.reconcile(now);
}

// Evaluate real ready work for each confirmed role before the Manager decides.
export function discoverCloneRequests(now:number){
  for(const team of cloneTeams()){
    if(!baselineTeamEligibility().some(t=>t.businessId===team.businessId && t.eligible))continue;
    for(const requesterId of team.agentIds){
      const role=team.roles?.[requesterId];
      if(!role)continue;
      try{cloneRequests.submit(requesterId,{businessId:team.businessId,requesterId,role},now);}
      catch{/* Missing or unavailable evidence cannot authorize growth. */}
    }
  }
}
