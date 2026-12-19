import { tendersSource } from "./discovery-source-tenders.js";
import type { DiscoverySource } from "./discovery-scheduler.js";
import { directorySource } from "./discovery-source-directory.js";
import { requestsSource } from "./discovery-source-requests.js";
import { inboundSource } from "./discovery-inbound.js";
import { recordedRequestsSource } from "./discovery-recorded-requests.js";

// Evaluated adapters are registered here. Unbound sources have no inventory.
export function discoverySources(): readonly DiscoverySource[] {
  return [inboundSource, recordedRequestsSource, requestsSource, directorySource, tendersSource];
}
