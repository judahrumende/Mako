import {businessSalesStatus} from "../integrations/business-sales.js";
import {mailStatus} from "../sales-mail.js";
import {salesSearchStatus} from "../sales.js";
import {approvedServiceIds} from "./service-mandate.js";

export function mailbox(){
  const business=businessSalesStatus();
  return business.connected ? business.mailboxActive ? business.email : null : mailStatus().email;
}
export function channels(){
  const business=businessSalesStatus();
  const search=salesSearchStatus();
  const issues:string[]=[];
  if(!(business.connected ? business.mailboxActive : mailStatus().connected)) issues.push("Connect an authorised sales inbox.");
  const digital=approvedServiceIds().length>0;
  if(search.demandTest?.serviceId && !digital) issues.push("Select services or start a new Sales test.");
  if(!digital && (!search.enabled || !search.configured)) issues.push("Enable discovery in Sales.");
  if(!search.demandTest || search.demandTest.blocker) issues.push("Approve an active demand test in Sales.");
  return issues;
}
