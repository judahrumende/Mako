import {
  browserAttention, browserControl, browserHeartbeat, browserInput, captureBrowserFrame, readBrowserView,
  type BrowserControl, type BrowserInput, type BrowserView, type BrowserViewScope,
} from "./agent-browser.js";
import { requestBrowserRelay } from "./browser-relay.js";

export async function readScreen(agentId: string): Promise<BrowserView> {
  const local = readBrowserView(agentId);
  if (!local.external) return local;
  try { return await requestBrowserRelay<BrowserView>({ op: "view", agentId }) ?? local; }
  catch { return local; }
}
export async function screenAttention() {
  const local = browserAttention();
  try {
    const remote = await requestBrowserRelay<typeof local>({ op: "attention" });
    return [...local, ...remote.filter(item => !local.some(row => row.agentId === item.agentId && row.jobId === item.jobId))];
  } catch { return local; }
}
function routeScreenInteraction(scope: BrowserViewScope, message: object, local: () => Promise<BrowserView>) {
  return readBrowserView(scope.agentId).external
    ? requestBrowserRelay<BrowserView>({ ...message, scope })
    : local();
}
export function screenControl(scope: BrowserViewScope, action: BrowserControl, client: string, teachingId?: string) {
  return routeScreenInteraction(scope, { op: "control", action, client, teachingId }, () => browserControl(scope, action, client, teachingId));
}
export function screenInput(scope: BrowserViewScope, input: BrowserInput, client: string) {
  return routeScreenInteraction(scope, { op: "input", input, client }, () => browserInput(scope, input, client));
}
export function screenHeartbeat(scope: BrowserViewScope, client: string) {
  return routeScreenInteraction(scope, { op: "control", action: "heartbeat", client },
    () => browserHeartbeat(scope, client));
}
export async function screenFrame(scope: BrowserViewScope) {
  if (!readBrowserView(scope.agentId).external) return captureBrowserFrame(scope);
  const data = await requestBrowserRelay<string | null>({ op: "frame", scope });
  return data ? Buffer.from(data, "base64") : null;
}
