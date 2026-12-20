import {parentPort,workerData} from "node:worker_threads";
import {allServices} from "./service-catalog.js";
import {researchMatch} from "./research-match.js";

const offers=allServices.map(s=>s.id);
parentPort!.postMessage((workerData as string[]).map(text=>researchMatch(text,offers)));
