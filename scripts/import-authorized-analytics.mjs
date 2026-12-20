import {readFileSync,statSync} from "node:fs";
import {searchConsoleResearch,ebayTrafficResearch} from "../src/commerce/authorized-analytics.ts";
import {importChannelEvidence} from "../src/commerce/channel-evidence.ts";

const [kind,configFile,confirm]=process.argv.slice(2);
if(!["search-console","ebay-traffic"].includes(kind) || !configFile || confirm!=="--confirm-authorised-property")
  throw Error("Pass search-console or ebay-traffic, a private JSON configuration path, and --confirm-authorised-property.");
if(statSync(configFile).size>1024*1024)throw Error("Configuration exceeds 1 MiB.");
const config=JSON.parse(readFileSync(configFile,"utf8"));
if(!config.businessId || !config.permission || !config.start || !config.end)throw Error("Missing scoped configuration.");
const {finderAssignment}=await import("../src/commerce/customer-finder.ts");
const before=finderAssignment(config.businessId);
if(before?.status!=="active")throw Error("An active funded Customer Finder is required.");
const token=process.env.MAKO_ANALYTICS_ACCESS_TOKEN??"";
const rows=kind==="search-console"
  ?await searchConsoleResearch({property:config.property,start:config.start,end:config.end,token})
  :await ebayTrafficResearch({listings:config.listings,start:config.start,end:config.end,token});
const after=finderAssignment(config.businessId);
if(after?.status!=="active" || after.id!==before.id || after.managerId!==before.managerId)throw Error("Finder assignment changed during the read.");
const channel=kind==="search-console"?"search":"ecommerce";
if(rows.length)console.log(importChannelEvidence({businessId:config.businessId,channel,permission:config.permission,confirmed:true,records:rows}));
else console.log("No usable aggregate rows returned.");
