import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { approvedModelSpending } from "../src/inference/approved-model-spending.js";
import { OPENAI_MODEL } from "../src/inference/openai-session.js";
import { OPENROUTER_MODEL } from "../src/inference/openrouter.js";
import { agentDirectory, agentIds } from "../src/fleet-paths.js";
import { loadAgent, stateFile } from "../src/local-config.js";
import { assertWorkerLease, withWorkerLock } from "../src/dispatch-lock.js";
import { businessWorkMember } from "../src/commerce/team-dispatch.js";
import { commercialEnabled } from "../src/commerce/commercial-mandate.js";
import { capabilityPolicyVersion } from "../src/commerce/capability-authority.js";
import {
  capabilityScopeObserved,
  readCapabilitySummary,
  registerSignedCapabilityCorpus,
  replaceCapabilityScope,
  type CapabilityCorpusCase,
  type CapabilityScope,
} from "../src/commerce/agent-capabilities.js";

type Pack = {
  scope: CapabilityScope;
  cases: CapabilityCorpusCase[];
  sourceReference: string;
  signature: string;
};

function usage(): string {
  return "Usage: pnpm capability:provision -- --agent <id> --pack <signed-pack.json>";
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function readPack(file: string): Pack {
  const bytes = readFileSync(file);
  if (bytes.byteLength > 2_000_000) throw new Error("Signed capability pack exceeds 2 MB.");
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Signed capability pack must be a JSON object.");
  const record = value as Record<string, unknown>;
  const fields = Object.keys(record).sort().join(",");
  if (fields !== "cases,scope,signature,sourceReference" || !record.scope || !Array.isArray(record.cases) ||
      typeof record.sourceReference !== "string" || typeof record.signature !== "string") {
    throw new Error("Signed capability pack must contain only scope, cases, sourceReference and signature.");
  }
  return record as unknown as Pack;
}

async function main(): Promise<void> {
  if (process.argv.includes("--help")) {
    console.log(usage());
    return;
  }
  const id = argument("--agent");
  const file = argument("--pack");
  const replacementDigest = argument("--replace");
  const replacementReason = argument("--reason");
  if (Boolean(replacementDigest) !== Boolean(replacementReason)) {
    throw new Error("--replace and --reason must be supplied together.");
  }
  if (!id || !file || !agentIds().includes(id)) throw new Error(`${usage()} Agent ID must name an existing local Agent.`);
  if (process.env.ARCHIPELAGO_FIXTURE_URL) throw new Error("Capability packs cannot be provisioned in fixture mode.");
  if (!process.env.ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY) {
    throw new Error("Set ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY to the trusted release public key first.");
  }
  const pack = readPack(file);
  if (pack.scope.agentId !== id) throw new Error("Signed pack is bound to a different Agent.");
  const directory = agentDirectory(id);
  const acquired = await withWorkerLock(directory, async lease => {
    assertWorkerLease(lease, stateFile(directory));
    const db = new Database(stateFile(directory), { fileMustExist: true, timeout: 0 });
    try {
      const identity = db.prepare<[], { value: string }>(
        "SELECT value FROM identity WHERE key='archipelago_id'").get();
      const previous = replacementDigest
        ? readCapabilitySummary(db).find(item => item.digest === replacementDigest && item.scope.agentId === id)
        : undefined;
      if (identity?.value !== id || replacementDigest && (!previous || !replacementReason?.trim()) ||
          !replacementDigest && !capabilityScopeObserved(db, pack.scope)) {
        throw new Error("Signed pack must match an exact, currently observed local capability scope.");
      }
      const config = loadAgent(directory);
      const policy = approvedModelSpending(config);
      const monetary = policy.monetary;
      const model = monetary?.provider === "openai" ? OPENAI_MODEL
        : monetary?.provider === "openrouter" ? OPENROUTER_MODEL : undefined;
      const policyVersion = capabilityPolicyVersion(config);
      if (!config.unattended || typeof config.unattended !== "object" || !monetary?.automatic ||
          monetary.provider !== pack.scope.provider || model !== pack.scope.model ||
          pack.scope.route === "business-work" && (pack.scope.policyVersion !== policyVersion ||
            !commercialEnabled() || !businessWorkMember(pack.scope.businessId, id))) {
        throw new Error("Current unattended provider, model, Business membership or policy does not match the signed scope.");
      }
      return db.transaction(() => {
        const digest = registerSignedCapabilityCorpus(db, pack.scope, pack.cases, pack.sourceReference, pack.signature);
        if (previous) replaceCapabilityScope(db, previous.scope, pack.scope, replacementReason!);
        return digest;
      }).immediate();
    } finally { db.close(); }
  });
  if (!acquired) throw new Error("The Agent is busy. Retry after its current worker or assessment releases the lock.");
  console.log(`Provisioned signed capability corpus for ${id}.`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Capability pack provisioning failed.");
  process.exitCode = 1;
});
