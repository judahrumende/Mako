import {organisationSource} from "./organisation-discovery.js";
import {channelSource} from "./channel-discovery.js";
import {globalSource} from "./global-source.js";
import {asicSource, procurementSource} from "./open-discovery.js";
import { sellbirdSource } from "./discovery-sellbird.js";
import { referralsSource } from "./discovery-source-referrals.js";
import { signalsSource } from "./discovery-source-signals.js";
import { tendersSource } from "./discovery-source-tenders.js";
import type { DiscoverySource } from "./discovery-scheduler.js";
import { marketplaceSource } from "./discovery-source-marketplace.js";
import { directorySource } from "./discovery-source-directory.js";
import { requestsSource } from "./discovery-source-requests.js";
import { inboundSource } from "./discovery-inbound.js";
import { recordedRequestsSource } from "./discovery-recorded-requests.js";

// Evaluated adapters are registered here. Unbound sources have no inventory.
export function discoverySources(): readonly DiscoverySource[] {
  return [signalsSource, inboundSource, recordedRequestsSource, requestsSource, directorySource, tendersSource, marketplaceSource, referralsSource, sellbirdSource, asicSource, procurementSource("fts"), procurementSource("contracts"), globalSource, channelSource, organisationSource];
}
