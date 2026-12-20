// Advance one real dispatch cycle in a new process against the disposable home.
// Dispatch only queues work. Provider calls are prohibited in this process.
import "./commercial-fixture-clock.js";
import {dispatchTeams} from "../../commerce/team-dispatch.js";
globalThis.fetch=async()=>{throw Error("External fetch disabled in dispatch fixture.");};
console.log(JSON.stringify(dispatchTeams(Date.now())));
