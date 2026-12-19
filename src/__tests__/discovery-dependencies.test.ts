import {readFileSync,existsSync} from "node:fs";
import {dirname,resolve,relative} from "node:path";
import ts from "typescript";
import {expect,it} from "vitest";

// Follow static value imports and re-exports. Type-only references do not
// load modules at runtime and can safely describe the scheduler's contracts.
function runtimePath(start:string,target:string):string[]|null{
  const seen=new Set<string>();
  function visit(file:string,path:string[]):string[]|null{
    if(file===target)return path;
    if(seen.has(file))return null;
    seen.add(file);
    const source=ts.createSourceFile(file,readFileSync(file,"utf8"),ts.ScriptTarget.Latest,true);
    for(const statement of source.statements){
      let spec:ts.Expression|undefined;
      if(ts.isImportDeclaration(statement)){
        const clause=statement.importClause;
        if(clause?.isTypeOnly)continue;
        if(clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.length && clause.namedBindings.elements.every(e=>e.isTypeOnly))continue;
        spec=statement.moduleSpecifier;
      }else if(ts.isExportDeclaration(statement)){
        if(statement.isTypeOnly)continue;
        if(statement.exportClause && ts.isNamedExports(statement.exportClause) &&
          statement.exportClause.elements.length && statement.exportClause.elements.every(e=>e.isTypeOnly))continue;
        spec=statement.moduleSpecifier;
      }
      if(!spec || !ts.isStringLiteral(spec) || !spec.text.startsWith("."))continue;
      const next=resolve(dirname(file),spec.text.replace(/\.js$/,".ts"));
      if(!existsSync(next))continue;
      const found=visit(next,[...path,next]);
      if(found)return found;
    }
    return null;
  }
  return visit(start,[start]);
}

it("keeps discovery scheduling independent of the commercial review orchestrator",()=>{
  const path=runtimePath(resolve("src/commerce/discovery-scheduler.ts"),resolve("src/commerce/commercial-decisions.ts"));
  expect(path?.map(file=>relative(process.cwd(),file))??null).toBeNull();
},20000);
