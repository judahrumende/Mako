import { expect, it } from "vitest";
import { DoopMcpAdapter } from "../commerce/doop-mcp.js";

it("reads complete frame content and design system without exposing mutable provider operations",async()=>{
  const calls:Array<{tool:string;args:Record<string,unknown>}>=[];
  const adapter=new DoopMcpAdapter(async(tool,args)=>{
    calls.push({tool,args});
    switch(tool){
      case "get_profile": return {id:"owner"};
      case "list_canvases": return [{id:"canvas",ownerId:"owner",name:"site"}];
      case "get_canvas": return {id:"canvas",pages:[{id:"page",name:"Draft"}],
        frames:[{id:"frame"}],tokens:[{name:"color"}],components:[{id:"component",name:"Button",signature:"v1",instances:5}]};
      case "get_frame": return {id:"frame",name:"Desktop",html:"<main>Site</main>",width:1440};
      case "create_frame": return {ok:true};
      default: throw Error("Unexpected tool");
    }
  });
  expect(await adapter.profile()).toEqual({id:"owner"});
  expect(await adapter.list()).toHaveLength(1);
  const content=await adapter.read("canvas");
  expect(content.frames[0]).toMatchObject({id:"frame",html:"<main>Site</main>",width:1440});
  expect(content.components).toEqual([{id:"component",name:"Button",signature:"v1"}]);
  await adapter.createFrame("canvas",{name:"Mobile",html:"<main>Mobile</main>",width:390,fitToContent:"height"});
  expect(calls.at(-1)).toEqual({tool:"create_frame",args:{canvas_id:"canvas",name:"Mobile",
    html:"<main>Mobile</main>",width:390,fit_to_content:"height",agent_name:"Codex"}});
});
