import fs from "node:fs";
import { connectivity, onlineFetch, requireOnline } from "../state/connectivity.js";
import path from "node:path";
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { fleetDirectory } from "../fleet-paths.js";
import { InferenceStop, ProviderUnavailable } from "./client.js";
import { withFleetLock } from "../dispatch-lock.js";
import { setTimeout as delay } from "node:timers/promises";
import { privateRead, privateWrite } from "../private-storage.js";
import { requireHostServiceIdentity } from "../host-service-identities.js";
import { accessRejected, connectionEvidence, type ConnectionStatus } from "../connection-evidence.js";
export { privateRead, privateWrite } from "../private-storage.js";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const scopes = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const tokenEndpoint = `${issuer}/api/accounts/oauth/token`;

interface Session {
  clientId: string;
  subject: string;
  email: string;
  accessToken: string;
  refreshToken: string;
  idToken: string;
  expiresAt: number;
  checkedAt: number;
  model: string;
  models?: string[];
  scopes: string[];
  refreshedAt: number;
}

function session(): Session | undefined {
  const value = privateRead("chatgpt-session.json");
  if (!value) return undefined;
  const saved = JSON.parse(value);
  if (!saved || !["clientId", "subject", "email", "accessToken", "refreshToken", "idToken", "model"].every(
    field => typeof saved[field] === "string" && saved[field].length > 0) ||
    !["expiresAt", "checkedAt", "refreshedAt"].every(field => Number.isSafeInteger(saved[field])) ||
    !Array.isArray(saved.scopes) || !saved.scopes.includes("chatgpt.tokens.use.direct")) {
    throw new Error("Invalid ChatGPT connection storage.");
  }
  if (saved.models !== undefined && (!Array.isArray(saved.models) ||
      !saved.models.every((model: unknown) => typeof model === "string" && /^gpt-[0-9][\w.-]*$/.test(model)) ||
      (saved.models.length > 0 && !saved.models.includes(saved.model)))) {
    throw new Error("Invalid ChatGPT model catalog.");
  }
  return saved;
}

export function textEvidence(saved: Session) {
  return connectionEvidence("chatgpt", saved.subject, saved.clientId, saved.email, saved.accessToken, saved.refreshToken);
}

export function textHealth(): ConnectionStatus | undefined {
  const saved = session();
  if (!saved) return;
  const expired = saved.expiresAt <= Date.now() || saved.refreshedAt + 30 * 86_400_000 <= Date.now();
  const result = textEvidence(saved).status(expired);
  if (!expired && saved.models?.length === 0) return { ...result, state: "unavailable" };
  return result;
}

export function chatGptStatus() {
  try {
    const saved = session();
    if (saved && saved.refreshedAt + 30 * 86_400_000 > Date.now()) {
      return { connected: true, email: saved.email, model: saved.models?.length === 0 ? null : saved.model, models: saved.models ?? [saved.model], checkedAt: saved.checkedAt };
    }
  } catch {
    // A damaged or inaccessible credential must not be treated as connected.
  }
  return { connected: false, email: null, model: null, models: [], checkedAt: null };
}

function random() {
  return randomBytes(32).toString("base64url");
}

function hostId() {
  const saved = privateRead("chatgpt-host-id");
  if (saved) return saved;
  const id = `urn:uuid:${randomUUID()}`;
  privateWrite("chatgpt-host-id", id);
  return id;
}

interface Authorization {
  state: string;
  nonce: string;
  verifier: string;
  redirectUri: string;
  clientId: string;
  returnUrl: string;
  expiresAt: number;
}

let pending: Authorization | undefined;

export function beginChatGptSignIn(origin: string, returnPath: string) {
  requireOnline();
  const previous = session();
  const local = new URL(origin);
  const redirectUri = `http://127.0.0.1:${local.port}/auth/callback`;
  const clientId = previous?.clientId ?? "dynamic_agent_client";
  const attempt = { state: random(), nonce: random(), verifier: random(), redirectUri, clientId,
    returnUrl: new URL(returnPath, local).href, expiresAt: Date.now() + 10 * 60_000 };
  pending = attempt;
  const params = new URLSearchParams({
    client_id: clientId, ext_agent_host_id: hostId(), response_type: "code",
    redirect_uri: redirectUri, scope: scopes, resource, state: attempt.state, nonce: attempt.nonce,
    code_challenge_method: "S256", code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
  });
  if (!previous) params.set("agent_name_hint", "Archipelago");
  return `${issuer}/api/accounts/authorize?${params}`;
}

export function firstChatGptSignInUrl(origin: string, returnPath: "/agents/new/chief-of-staff" | "/settings#connections",
  requested = process.env.ARCHIPELAGO_OPEN_BROWSER === "1"): string | undefined {
  if (!requested || process.env.ARCHIPELAGO_FIXTURE_URL || chatGptStatus().connected || connectivity()) return undefined;
  try {
    fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(fleetDirectory(), "chatgpt-first-sign-in-attempt"), "attempted\n",
      { flag: "wx", mode: 0o600, flush: true });
    return beginChatGptSignIn(origin, returnPath);
  } catch {
    return undefined;
  }
}

async function exchange(params: Record<string, string>) {
  const response = await onlineFetch(tokenEndpoint, {
    method: "POST", redirect: "error", body: new URLSearchParams({ ...params, resource }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    if (params.grant_type === "refresh_token" && [400, 401, 403].includes(response.status)) {
      throw new ProviderUnavailable("auth", "ChatGPT authorization was rejected. Reconnect your account.");
    }
    throw new InferenceStop("auth", "ChatGPT authorization failed. Reconnect your account.");
  }
  const data = await response.json();
  if (typeof data.access_token !== "string" || !data.access_token || typeof data.refresh_token !== "string" || !data.refresh_token ||
      typeof data.token_type !== "string" || data.token_type.toLowerCase() !== "bearer" ||
      typeof data.expires_in !== "number" || !Number.isFinite(data.expires_in) || data.expires_in <= 0 ||
      typeof data.scope !== "string" || !data.scope.split(/\s+/).includes("chatgpt.tokens.use.direct") ||
      !data.scope.split(/\s+/).includes("resource.invoke")) {
    throw new InferenceStop("auth", "ChatGPT plan permission was not granted.");
  }
  return { accessToken: data.access_token as string, refreshToken: data.refresh_token as string,
    expiresAt: Date.now() + Math.floor(data.expires_in * 1000), idToken: data.id_token,
    scopes: data.scope.split(/\s+/) as string[], refreshedAt: Date.now() };
}

async function verifiedIdentity(token: string, clientId: string, nonce: string) {
  const [header, payload, signature, ...extra] = token.split(".");
  if (!header || !payload || !signature || extra.length) throw new Error("Invalid ChatGPT identity.");
  const metadata = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  if (metadata.alg !== "RS256" || typeof metadata.kid !== "string") throw new Error("Invalid ChatGPT signature.");
  const discovery = await onlineFetch(`${issuer}/.well-known/openid-configuration`, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!discovery.ok) throw new Error("Could not verify ChatGPT identity.");
  const { jwks_uri } = await discovery.json();
  const keysUrl = new URL(jwks_uri);
  if (keysUrl.origin !== issuer) throw new Error("Invalid ChatGPT verification endpoint.");
  const response = await onlineFetch(keysUrl, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("Could not verify ChatGPT identity.");
  const { keys } = await response.json();
  const key = keys.find((entry: { kid: string; kty: string }) => entry.kid === metadata.kid && entry.kty === "RSA");
  if (!key || !verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), createPublicKey({ key, format: "jwk" }),
    Buffer.from(signature, "base64url"))) throw new Error("Invalid ChatGPT signature.");
  if (claims.iss !== issuer || !(claims.aud === clientId || Array.isArray(claims.aud) && claims.aud.includes(clientId)) ||
      typeof claims.exp !== "number" || claims.exp <= Date.now() / 1000 || claims.nonce !== nonce ||
      typeof claims.sub !== "string" || typeof claims.email !== "string") throw new Error("Invalid ChatGPT identity.");
  return { subject: claims.sub as string, email: claims.email as string };
}

export async function completeChatGptSignIn(query: URLSearchParams) {
  const attempt = pending;
  if (!attempt || attempt.expiresAt < Date.now() || query.get("state") !== attempt.state) throw new Error("Sign-in expired.");
  pending = undefined;
  if (query.has("error")) return attempt.returnUrl;
  const code = query.get("code");
  const clientId = query.get("client_id") ?? attempt.clientId;
  if (!code || !/^oaiapp_[a-zA-Z0-9_-]+$/.test(clientId) ||
      attempt.clientId !== "dynamic_agent_client" && clientId !== attempt.clientId) throw new Error("Invalid ChatGPT callback.");
  const tokens = await exchange({ grant_type: "authorization_code", client_id: clientId, code,
    redirect_uri: attempt.redirectUri, code_verifier: attempt.verifier });
  if (typeof tokens.idToken !== "string") throw new Error("Missing ChatGPT identity.");
  const identity = await verifiedIdentity(tokens.idToken, clientId, attempt.nonce);
  requireHostServiceIdentity("chatgpt", JSON.stringify([identity.subject, clientId]));
  const previous = session();
  if (previous && (previous.subject !== identity.subject || previous.clientId !== clientId)) {
    throw new Error("Reconnect the same ChatGPT account.");
  }
  const models = await eligibleModels(tokens.accessToken);
  const model = models.includes("gpt-6.2-sol") ? "gpt-6.2-sol" : models[0];
  if (!model) throw new Error("No eligible ChatGPT text model was found.");
  const saved = { ...tokens, ...identity, clientId, model, models, checkedAt: Date.now() } satisfies Session;
  privateWrite("chatgpt-session.json", JSON.stringify(saved));
  textEvidence(saved).record("verified");
  return attempt.returnUrl;
}

class CatalogFailure extends InferenceStop {
  constructor(readonly status: number) {
    super("auth", "Could not retrieve ChatGPT models. Reconnect your account.");
  }
}

async function eligibleModels(accessToken: string): Promise<string[]> {
  const response = await onlineFetch(`${resource}/models`, {
    headers: { Authorization: `Bearer ${accessToken}` }, redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new CatalogFailure(response.status);
  const catalog = await response.json();
  const models: string[] = Array.isArray(catalog.models) ? catalog.models.flatMap((item: { visibility?: string; slug?: string } | null) =>
    item?.visibility === "list" && typeof item.slug === "string" && /^gpt-[0-9][\w.-]*$/.test(item.slug) ? [item.slug] : []) : [];
  return [...new Set(models)];
}

async function authorizedSession(): Promise<Session> {
  const saved = session();
  if (!saved) throw new ProviderUnavailable("auth", "Connect your ChatGPT account first.");
  let current = saved;
  if (saved.expiresAt <= Date.now() + 60_000) {
    const tokens = await exchange({ grant_type: "refresh_token", client_id: saved.clientId, refresh_token: saved.refreshToken })
      .catch(error => {
        textEvidence(saved).record(error instanceof ProviderUnavailable ? "rejected" : "unavailable");
        throw error;
      });
    current = { ...saved, ...tokens, idToken: saved.idToken };
    privateWrite("chatgpt-session.json", JSON.stringify(current));
  }
  return current;
}

export async function chatGptAccess(requestedModel?: string, signal?: AbortSignal) {
  const deadline = Date.now() + 30_000;
  do {
    if (signal?.aborted) throw new InferenceStop("limit", "Worker stopped while waiting for the ChatGPT account.");
    const result = await withFleetLock(fleetDirectory(), "chatgpt-session", async () => {
      const current = await authorizedSession();
      if (requestedModel) {
        const refreshed = await refreshModels(current);
        if (!refreshed.models?.includes(requestedModel)) throw new InferenceStop("auth", "The selected ChatGPT model is no longer available.");
        return { ...refreshed, model: requestedModel };
      }
      if (current.models?.length === 0) throw new ProviderUnavailable("auth", "No eligible ChatGPT model is available. Reconnect your account.");
      return current;
    });
    if (result) return result;
    await delay(100, undefined, { signal });
  } while (Date.now() < deadline);
  throw new InferenceStop("transport", "ChatGPT account refresh is busy.");
}

async function refreshModels(current: Session): Promise<Session> {
  const evidence = textEvidence(current);
  const models = await eligibleModels(current.accessToken).catch(error => {
    evidence.record(error instanceof CatalogFailure && accessRejected(error.status) ? "rejected" : "unavailable");
    throw error;
  });
  const model = models.includes(current.model) ? current.model : models[0] ?? current.model;
  const refreshed = { ...current, models, model, checkedAt: Date.now() };
  privateWrite("chatgpt-session.json", JSON.stringify(refreshed));
  evidence.record(models.length ? "verified" : "unavailable");
  return refreshed;
}

export async function refreshChatGptModels() {
  await refreshModels(await authorizedSession());
  return chatGptStatus();
}
