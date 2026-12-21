import {readFileSync} from "node:fs";
import {importChannelEvidence} from "../src/commerce/channel-evidence.js";

const [file,confirmation]=process.argv.slice(2);
if(!file || confirmation!=="--confirm-research")throw Error("Pass a JSON file and --confirm-research.");
const input=JSON.parse(readFileSync(file,"utf8"));
console.log(importChannelEvidence({...input,confirmed:true}));
