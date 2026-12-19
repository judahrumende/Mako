import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { CanvasContent, DoopAdapter, PrivateFrameInput } from "./doop-allocation.js";

type ToolCall = (tool: string, args: Record<string, unknown>) => Promise<unknown>;
type Frame = {id:string; name:string; pageId?:string; html:string; status?:string; x?:number; y?:number; width?:number; height?:number};
type Canvas = {id:string; pages:unknown[]; frames:Frame[]; tokens?:unknown; components?:Array<{id:string;name:string;signature:string}>; guidelines?:unknown};
function record(value:unknown):Record<string,unknown> {
  if (!value || typeof value!=="object" || Array.isArray(value)) throw Error("Invalid Doop response.");
  return value as Record<string,unknown>;
}
function string(value:unknown) {
  if (typeof value!=="string" || !value) throw Error("Invalid Doop response.");
  return value;
}

// The transport accepts only the operations used by private allocation and
// additive draft generation. It exposes no publishing or deployment methods.
export class DoopMcpAdapter implements DoopAdapter {
  constructor(private call:ToolCall) {}
  async profile() {
    const p=record(await this.call("get_profile",{}));
    return {id:string(p.id)};
  }
  async list() {
    const rows=await this.call("list_canvases",{});
    if (!Array.isArray(rows)) throw Error("Doop canvas inventory is unavailable.");
    return rows.map(value=>{
      const c=record(value);
      return {id:string(c.id),ownerId:string(c.ownerId),name:string(c.name)};
    });
  }
  async read(id:string):Promise<CanvasContent> {
    const c=record(await this.call("get_canvas",{canvas_id:id,agent_name:"Codex"})) as unknown as Canvas;
    if (c.id!==id || !Array.isArray(c.frames) || !Array.isArray(c.pages)) throw Error("Doop canvas is unavailable.");
    const frames=await Promise.all(c.frames.map(async f=>{
      const r=record(await this.call("get_frame",{frame_id:string(f.id),agent_name:"Codex"})) as unknown as Frame;
      if (r.id!==f.id || typeof r.html!=="string") throw Error("Doop frame is unavailable.");
      return {id:r.id,name:string(r.name),html:r.html,pageId:r.pageId,status:r.status,
        x:r.x,y:r.y,width:r.width,height:r.height};
    }));
    return {frames, pages:c.pages, tokens:c.tokens??[],
      components:(c.components??[]).map(({id,name,signature})=>({id,name,signature})), guidelines:c.guidelines??[]};
  }
  async create(name:string) {
    const result=await this.call("create_canvas",{name,agent_name:"Codex"});
    if (typeof result==="string") throw Error("Doop canvas creation was unconfirmed.");
    const r=record(result);
    return string(r.id??(r.canvas && record(r.canvas).id));
  }
  async createFrame(id:string,frame:PrivateFrameInput) {
    await this.call("create_frame",{canvas_id:id,name:frame.name,html:frame.html,
      width:frame.width,fit_to_content:frame.fitToContent,agent_name:"Codex"});
  }
}

// Codex supplies the authenticated Doop connection. No credentials are copied
// into the workspace. Close the subprocess after each bounded operation.
export async function withDoopMcp<T>(fn:(adapter:DoopMcpAdapter)=>Promise<T>):Promise<T> {
  const child=spawn("codex",["app-server"],{stdio:["pipe","pipe","ignore"],shell:false});
  let next=0, closed=false;
  const waiting=new Map<number,{resolve:(v:unknown)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
  const fail=()=>{
    closed=true;
    for(const w of waiting.values()){clearTimeout(w.timer);w.reject(Error("Codex Doop connection unavailable."));}
    waiting.clear();
  };
  child.on("error",fail);
  child.on("exit",fail);
  child.stdin.on("error",fail);
  const lines=createInterface({input:child.stdout});
  lines.on("line",line=>{
    let msg:{id?:number;result?:unknown;error?:unknown};
    try {msg=JSON.parse(line);} catch {return;}
    if (typeof msg.id!=="number") return;
    const w=waiting.get(msg.id);
    if (!w) return;
    clearTimeout(w.timer);waiting.delete(msg.id);
    if(msg.error) w.reject(Error("Codex Doop request failed."));
    else w.resolve(msg.result);
  });
  const send=(method:string,params:unknown)=>new Promise<unknown>((resolve,reject)=>{
    if(closed){reject(Error("Codex Doop connection unavailable."));return;}
    const id=++next;
    const timer=setTimeout(()=>{waiting.delete(id);reject(Error("Codex Doop request timed out."));},45000);
    waiting.set(id,{resolve,reject,timer});
    child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
  });
  try {
    await send("initialize",{clientInfo:{name:"mako_private_doop",version:"1.0"},capabilities:{experimentalApi:true}});
    child.stdin.write('{"jsonrpc":"2.0","method":"initialized"}\n');
    const thread=record(await send("thread/start",{ephemeral:true,approvalPolicy:"never"}));
    const threadId=string(record(thread.thread).id);
    const status=record(await send("mcpServerStatus/list",{threadId,serverName:"doop"}));
    if (!Array.isArray(status.data) || !status.data.some(s=>s && typeof s==="object" && "name" in s && s.name==="doop"))
      throw Error("Connect Doop in Codex before allocating canvases.");
    const allowed=new Set(["get_profile","list_canvases","get_canvas","get_frame","create_canvas","create_frame"]);
    const call:ToolCall=async(tool,args)=>{
      if(!allowed.has(tool)) throw Error("Unsupported Doop operation.");
      const result=record(await send("mcpServer/tool/call",{threadId,server:"doop",tool,arguments:args}));
      if(result.isError || !Array.isArray(result.content)) throw Error("Doop denied or could not complete the request.");
      const text=record(result.content[0]).text;
      if(typeof text!=="string") throw Error("Invalid Doop response.");
      try {return JSON.parse(text);} catch {return text;}
    };
    return await fn(new DoopMcpAdapter(call));
  } finally {
    lines.close();fail();child.kill();
  }
}
