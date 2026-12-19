import { referralsSource } from "./discovery-source-referrals.js";
import { tendersSource } from "./discovery-source-tenders.js";
import type { DiscoverySource } from "./discovery-scheduler.js";
import { directorySource } from "./discovery-source-directory.js";
import { requestsSource } from "./discovery-source-requests.js";
import { recordedRequestsSource } from "./discovery-recorded-requests.js";

// Evaluated adapters are registered here. Unbound sources have no inventory.
export function discoverySources(): readonly DiscoverySource[] {
  return [recordedRequestsSource, requestsSource, directorySource, tendersSource, referralsSource];
}
