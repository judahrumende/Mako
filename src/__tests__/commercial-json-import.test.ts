import { expect, it, vi } from "vitest";
import { createJsonImport } from "../dashboard/public/commercial-json-import.js";

it("ignores an older file after a newer selection and blocks confirmation while reading", async () => {
  let resolveOld!: (s:string)=>void, resolveNew!: (s:string)=>void;
  const records={value:"original"}, message={textContent:""}, reset=vi.fn(), loading=vi.fn();
  const controller=createJsonImport({records,message,reset,loading,success:"Review"});
  const old=controller.load({size:1,text:()=>new Promise<string>(r=>resolveOld=r)});
  const newer=controller.load({size:1,text:()=>new Promise<string>(r=>resolveNew=r)});
  expect(controller.isLoading()).toBe(true);
  resolveNew("new"); await newer;
  expect(controller.isLoading()).toBe(false);
  resolveOld("old"); await old;
  expect(records.value).toBe("new");
  expect(message.textContent).toBe("Review");
});
it("does not replace manually edited records when an earlier read finishes", async()=>{
  let resolve!: (s:string)=>void;
  const records={value:""}, message={textContent:""};
  const controller=createJsonImport({records,message,reset:()=>{},loading:()=>{},success:"Review"});
  const pending=controller.load({size:1,text:()=>new Promise<string>(r=>resolve=r)});
  expect(message.textContent).toBe("Loading file…");
  controller.invalidate(); records.value="edited";
  expect(message.textContent).toBe("");
  resolve("old"); await pending;
  expect(records.value).toBe("edited");
  expect(message.textContent).toBe("");
  expect(controller.isLoading()).toBe(false);
});
