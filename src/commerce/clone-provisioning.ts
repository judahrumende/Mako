import {businessStackCatalogue} from "../skills/business-stack.js";
import {withFleetLock} from "../dispatch-lock.js";
import {fleetDirectory} from "../fleet-paths.js";
import {cloneDecisionAuthority} from "./clone-decisions.js";
import {cloneRequests,cloneTeams,cloneWorkload,type CloneRequest} from "./clone-requests.js";
import {commercialMandate,operationStore} from "./commercial-mandate.js";
import {managedAgent,managedAgentId,managedIdentityConfirmed,managedReportingCurrent,provisionManagedAgent,
  type ManagedIntent} from "./managed-agent.js";
import {businessWorkMember} from "./team-dispatch.js";
import {offerBusinessWork} from "./work-claims.js";

function intentFor(r:CloneRequest):ManagedIntent {
  const item=businessStackCatalogue().roles.find(x=>x.role===r.role&&x.status==="approved"&&!x.retired);
  if(!item || r.roleFingerprint!==item.revision+":"+item.digest ||
    !r.decision?.maximumCostNanos || !r.decision.expiresAt)throw Error("The approved role or funding changed.");
  return {id:managedAgentId(r.id),businessId:r.businessId,managerId:r.managerId,
    managerGeneration:r.managerGeneration,role:r.role,revision:item.revision,
    maximumCostNanos:r.decision.maximumCostNanos,reviewCondition:"Approval expires at "+r.decision.expiresAt,
    origin:{kind:"clone",id:r.id,revision:r.revision}};
}

// The saved decision is a ceiling and a source identity. Each publication
// checks the live queue and authority again, including after an interrupted run.
function authorized(r:CloneRequest,now:number) {
  try{
    const current=cloneRequests.read(r.managerId,r.businessId,r.id);
    const team=cloneTeams().find(t=>t.businessId===r.businessId);
    if(!team || team.managerId!==r.managerId || team.generation!==r.managerGeneration ||
      team.pausedAgentIds?.includes(r.requesterId) ||
      team.roles?.[r.requesterId]!==r.role || !["approved","provisioning","blocked"].includes(current.state) ||
      current.revision!==r.revision || current.roleFingerprint!==r.roleFingerprint ||
      current.mandateRevision!==commercialMandate()?.revision ||
      current.decision?.approverId!==r.managerId || current.decision.revision!==r.revision ||
      current.decision.sourceRole!==r.role || (current.decision.expiresAt??0)<=now ||
      !businessWorkMember(r.businessId,r.managerId,true))return false;
    const evidence=cloneWorkload.read(r.managerId,{businessId:r.businessId,requesterId:r.requesterId,role:r.role},now);
    if(evidence.revision!==r.revision || !["clone","review-growth"].includes(evidence.recommendation))return false;
    return operationStore(false,db=>{
      const live=cloneDecisionAuthority(current,db,now);
      return !live.missing.length && !live.privateAccess.length && !live.pendingCovers && live.slots>0 &&
        live.maximumCostNanos>=(current.decision?.maximumCostNanos??Infinity) &&
        live.availableCostNanos>=(current.decision?.maximumCostNanos??Infinity);
    });
  }catch{return false;}
}

function offerRehearsal(r:CloneRequest,peer:string) {
  if(!businessWorkMember(r.businessId,peer) || !businessWorkMember(r.businessId,r.managerId,true))return;
  offerBusinessWork(r.managerId,{businessId:r.businessId,subject:{kind:"clone-rehearsal",id:r.id},
    action:"review",revision:r.roleFingerprint!,eligible:[peer],dueAt:r.createdAt,
    prompt:"Perform one independent private "+r.role+" rehearsal using your approved Business Stack procedures. "+
      "Review the worked examples and quality rules. Record findings, missing evidence and next steps. "+
      "Do not use another Agent's history or credentials. No external contact, purchases, publication or live effects."});
}

export async function provisionApprovedClone(manager:string,business:string,id:string,now:number) {
  let r=cloneRequests.read(manager,business,id);
  if(r.managerId!==manager || !["approved","provisioning","blocked","active"].includes(r.state))
    throw Error("A current Manager approval is required.");
  const peerId=managedAgentId(r.id);
  const saved=managedAgent(peerId);
  if(saved?.state==="retired" && r.state==="active")return r;
  // A confirmed publication is acknowledged even when authority has since
  // changed. New work remains subject to current membership and pause checks.
  if(saved?.state==="active" && managedIdentityConfirmed(saved) && managedReportingCurrent(saved)){
    r=cloneRequests.provisioningState(manager,business,id,peerId,now,"active","Independent peer confirmed.");
    offerRehearsal(r,peerId);
    return r;
  }
  if(r.state==="active" || saved?.state==="active")
    return cloneRequests.provisioningState(manager,business,id,peerId,now,"blocked",
      "The published peer or reporting relationship requires review.",true);
  if((r.decision?.expiresAt??0)<=now){
    if(r.state==="approved")return cloneRequests.releaseApproval(manager,business,id,now);
    try{
      const released=await withFleetLock(fleetDirectory(),"worker-approval",async()=>
        cloneRequests.expireUnpublished(manager,business,id,peerId,now));
      return released??r;
    }catch{
      return cloneRequests.provisioningState(manager,business,id,peerId,now,"blocked",
        "Expired approval has an unconfirmed publication and requires review.");
    }
  }
  // A temporary pause leaves the approval untouched until resume or expiry.
  if(cloneTeams().find(t=>t.businessId===business)?.pausedAgentIds?.includes(r.requesterId))return r;
  const intent=intentFor(r);
  if(!authorized(r,now))
    return cloneRequests.provisioningState(manager,business,id,intent.id,now,"blocked",
      "Current workload, Manager authority or funding no longer permits provisioning.");
  r=cloneRequests.provisioningState(manager,business,id,intent.id,now,"provisioning","Provisioning the approved peer.");
  try{
    const peer=await provisionManagedAgent(intent,now,()=>authorized(r,Math.max(now,Date.now())));
    if(peer.state!=="active")
      return cloneRequests.provisioningState(manager,business,id,intent.id,now,"blocked",peer.reason??"Peer provisioning blocked.");
    if(!managedIdentityConfirmed(intent)||!managedReportingCurrent(intent))
      return cloneRequests.provisioningState(manager,business,id,intent.id,now,"blocked","Publication requires review.");
    r=cloneRequests.provisioningState(manager,business,id,intent.id,now,"active","Independent peer confirmed.");
    offerRehearsal(r,intent.id);
    return r;
  }catch(error){
    // A crash or uncertain publication retains the original intent and
    // reservation. Recovery never creates a second identity.
    return cloneRequests.provisioningState(manager,business,id,intent.id,now,"blocked",
      error instanceof Error?error.message:"Peer provisioning requires review.");
  }
}

export async function reconcileCloneProvisioning(now:number) {
  const results:CloneRequest[]=[];
  for(const team of cloneTeams()){
    for(const r of cloneRequests.listForManager(team.managerId,team.businessId)){
      if(!["approved","provisioning","blocked","active"].includes(r.state))continue;
      try{results.push(await provisionApprovedClone(team.managerId,team.businessId,r.id,now));}
      catch{/* Preserve the recorded intent for the next reconciliation. */}
    }
  }
  return results;
}
