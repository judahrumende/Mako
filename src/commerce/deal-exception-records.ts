import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {readFinanceProjection} from "../manual-finance.js";
import {commercialMandate,commercialEnabled} from "./commercial-mandate.js";
import {communicationMandate} from "./communication-mandate.js";
import {approvedServiceIds} from "./service-mandate.js";
import {allServices} from "./service-catalog.js";
import {fleetPaused} from "../state/fleet-state.js";

type DB=Database.Database;
export type RequestedTerms={priceCents:number;turnaroundHours:number;currency:"AUD"|"USD";claims?:string;commitments?:string};
export type DealException={id:number;messageId:string;revision:string;request:RequestedTerms;reason:string;
  deadline:number;state:"pending"|"approved"|"declined"|"revised";proposalRevision:number|null;approvalScope:string|null};
type Context={messageId:string;leadId:string;state:string;body:string;subject:string;quote:string;experimentId:number;
  serviceId:string;expiresAt:number;organization:string;email:string;sourceUrl:string;evidence:string;
  stage:string;consentAt:number|null;consentExpiresAt:number|null};
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const has=(db:DB,t:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(t);
export function exceptionSchema(db:DB){
  db.exec(`CREATE TABLE IF NOT EXISTS deal_exceptions(
    id INTEGER PRIMARY KEY,messageId TEXT NOT NULL,revision TEXT NOT NULL,request TEXT NOT NULL,
    reason TEXT NOT NULL,deadline INTEGER NOT NULL,state TEXT NOT NULL,proposalRevision INTEGER,decidedAt INTEGER,approvalScope TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS deal_one_pending ON deal_exceptions(messageId) WHERE state='pending'`);
}
export function exceptionContext(db:DB,messageId:string,currency:"AUD"|"USD"){
  if(!has(db,"service_quotes") || !has(db,"proposal_capacity"))throw Error("Review the service draft.");
  const row=db.prepare<[string],Context>(`SELECT m.id messageId,m.leadId,m.state,m.body,m.subject,
    json_object('price',q.priceCents,'expires',q.expiresAt) quote,q.experimentId,q.serviceId,q.expiresAt,
    l.organization,l.email,l.sourceUrl,l.evidence,l.stage,l.consentAt,l.consentExpiresAt
    FROM sales_messages m JOIN service_quotes q ON q.messageId=m.id
    JOIN sales_leads l ON l.id=m.leadId WHERE m.id=? AND m.kind='quote'`).get(messageId);
  if(!row)throw Error("Review the service draft.");
  const cap=db.prepare<[string,string],{revision:number;terms:string}>(`SELECT revision,terms FROM proposal_capacity
    WHERE serviceId=? AND COALESCE(json_extract(terms,'$.currency'),'AUD')=? ORDER BY revision DESC LIMIT 1`).get(row.serviceId,currency);
  const proposal=has(db,"service_proposals")?db.prepare<[string],{revision:number;terms:string}>(
    "SELECT revision,terms FROM service_proposals WHERE messageId=? ORDER BY revision DESC LIMIT 1").get(messageId):undefined;
  const identity=readFinanceProjection((_db,f)=>f.businessIdentity());
  const business=has(db,"business_copies")?db.prepare<[number],{id:string;brand:string}>(
    "SELECT id,brand FROM business_copies WHERE experimentId=?").get(row.experimentId):undefined;
  const authority=communicationMandate().scopes.filter(s=>s.businessId===business?.id);
  const mandate=commercialMandate();
  const reply=has(db,"sales_replies")?db.prepare<[string],unknown>(
    "SELECT id,text,receivedAt FROM sales_replies WHERE leadId=? ORDER BY receivedAt DESC,rowid DESC LIMIT 1").get(row.leadId):undefined;
  const suppressed=has(db,"sales_suppressed") && !!db.prepare("SELECT 1 FROM sales_suppressed WHERE email=?").get(row.email);
  const enabled=commercialEnabled(),paused=fleetPaused(),services=approvedServiceIds();
  const scopeBinding=digest([cap,identity,business,authority,mandate?.revision,enabled,paused,services,
    allServices.find(s=>s.id===row.serviceId),row.email,row.stage,row.consentAt,row.consentExpiresAt,suppressed]);
  const snapshot={row,cap,proposal,scopeBinding,reply};
  return {row,cap,business,scopeBinding,revision:digest(snapshot),eligible:row.state==="draft" && row.stage==="qualified" &&
    !suppressed && !!row.email && !!row.consentAt && (row.consentExpiresAt??row.consentAt+30*86400000)>Date.now() &&
    !!cap && !!identity && !!business && enabled && !paused && services.includes(row.serviceId)};
}
export function saveDealException(db:DB,messageId:string,request:RequestedTerms,reason:string){
  exceptionSchema(db);
  const ctx=exceptionContext(db,messageId,request.currency);
  if(!ctx.business)return;
  const deadline=Math.min(ctx.row.expiresAt,Date.now()+86400000);
  const revision=digest([ctx.revision,request,deadline]);
  db.prepare("UPDATE deal_exceptions SET state='revised',decidedAt=? WHERE messageId=? AND state='pending'").run(Date.now(),messageId);
  return Number(db.prepare(`INSERT INTO deal_exceptions(messageId,revision,request,reason,deadline,state)
    VALUES(?,?,?,?,?,'pending')`).run(messageId,revision,JSON.stringify(request),reason,deadline).lastInsertRowid);
}
export function exceptionRecord(db:DB,id:number):DealException|undefined{
  if(!has(db,"deal_exceptions"))return;
  const row=db.prepare<[number],Omit<DealException,"request">&{request:string}>("SELECT * FROM deal_exceptions WHERE id=?").get(id);
  return row?{...row,request:JSON.parse(row.request) as RequestedTerms}:undefined;
}
export function checkExceptionRevision(db:DB,record:DealException){
  const ctx=exceptionContext(db,record.messageId,record.request.currency);
  if(!ctx.eligible || record.deadline<=Date.now() || digest([ctx.revision,record.request,record.deadline])!==record.revision)
    throw Error("This exception is stale or no longer permitted. Request a fresh review.");
  return ctx;
}
export function approvedException(db:DB,id:number,messageId:string,proposalRevision:number,priceCents:number){
  const r=exceptionRecord(db,id);
  if(!r || r.state!=="approved" || r.messageId!==messageId || r.proposalRevision!==proposalRevision ||
    r.request.priceCents!==priceCents)return false;
  const ctx=exceptionContext(db,messageId,r.request.currency);
  return r.approvalScope===ctx.scopeBinding;
}
