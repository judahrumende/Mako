import type { DiscoverySource } from "./discovery-scheduler.js";
import { requestsSource } from "./discovery-source-requests.js";
import { recordedRequestsSource } from "./discovery-recorded-requests.js";

// Evaluated adapters are registered here. Unbound sources have no inventory.
export function discoverySources(): readonly DiscoverySource[] {
  return [recordedRequestsSource, requestsSource];
}
