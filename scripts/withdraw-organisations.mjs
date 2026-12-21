import {withdrawOrganisations} from "../src/commerce/organisation-index.ts";

const [businessId,feed,confirm]=process.argv.slice(2);
if(!businessId || businessId.length>120 || !feed || !/^[a-zA-Z0-9:._-]{1,120}$/.test(feed) || confirm!=="--confirm-withdrawal")
  throw Error("Pass a Business ID, exact feed ID and --confirm-withdrawal.");
console.log(JSON.stringify({withdrawn:withdrawOrganisations(feed,businessId)}));
