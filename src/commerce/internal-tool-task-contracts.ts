import { createHash } from "node:crypto";

export type InternalToolTaskContract = Readonly<{
  taskKind: string;
  version: number;
  inputSchemaDigest: string;
  outputSchemaDigest: string;
  scopeClass: "business-internal";
  deterministic: true;
  effectClass: "read-only-transform";
}>;

export type InternalToolTaskSupport = "supported" | "unsupported";
export type InternalToolTaskRegistration = Readonly<{
  contract: InternalToolTaskContract;
  toolSupport: InternalToolTaskSupport;
}>;
export type InternalToolTaskRegistry = Readonly<Record<string, InternalToolTaskRegistration>>;

export type OwnerTaskChoice = Pick<InternalToolTaskContract,
  "taskKind" | "version" | "inputSchemaDigest" | "outputSchemaDigest"> &
  Pick<InternalToolTaskContract, "scopeClass" | "deterministic" | "effectClass">;

export type OwnerTaskChoiceResult =
  | { kind: "registered"; contract: InternalToolTaskContract; contractDigest: string; toolSupport: InternalToolTaskSupport }
  | { kind: "held"; reason: "invalid-choice" | "unregistered-task" | "schema-mismatch" | "invalid-registry" };

const slug = /^[a-z][a-z0-9-]{0,63}$/;
const digest = /^[a-f0-9]{64}$/;
const contractFields = ["deterministic", "effectClass", "inputSchemaDigest", "outputSchemaDigest", "scopeClass", "taskKind", "version"];
const choiceFields = ["deterministic", "effectClass", "inputSchemaDigest", "outputSchemaDigest", "scopeClass", "taskKind", "version"];
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function ownRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("A typed task contract is required.");
  return Object.fromEntries(Object.entries(value));
}

function exactFields(fields: Record<string, unknown>, expected: readonly string[]) {
  return Object.keys(fields).sort().join("\0") === [...expected].sort().join("\0");
}

function normalizeContract(value: unknown): InternalToolTaskContract {
  const fields = ownRecord(value);
  if (!exactFields(fields, contractFields) ||
      typeof fields.taskKind !== "string" || !slug.test(fields.taskKind) ||
      !Number.isSafeInteger(fields.version) || (fields.version as number) < 1 ||
      typeof fields.inputSchemaDigest !== "string" || !digest.test(fields.inputSchemaDigest) ||
      typeof fields.outputSchemaDigest !== "string" || !digest.test(fields.outputSchemaDigest) ||
      fields.scopeClass !== "business-internal" || fields.deterministic !== true ||
      fields.effectClass !== "read-only-transform") {
    throw new Error("Only versioned deterministic, read-only Business transformations can be registered.");
  }
  return Object.freeze({
    taskKind: fields.taskKind,
    version: fields.version as number,
    inputSchemaDigest: fields.inputSchemaDigest,
    outputSchemaDigest: fields.outputSchemaDigest,
    scopeClass: "business-internal",
    deterministic: true,
    effectClass: "read-only-transform",
  });
}

function key(taskKind: string, version: number) {
  return `${taskKind}@${version}`;
}

/** Build a source-controlled owner registry; it contains contracts only, never Job or customer data. */
export function createInternalToolTaskRegistry(entries: readonly InternalToolTaskRegistration[]): InternalToolTaskRegistry {
  if (!Array.isArray(entries)) throw new Error("An owner-registered task list is required.");
  const registry: Record<string, InternalToolTaskRegistration> = Object.create(null) as Record<string, InternalToolTaskRegistration>;
  for (const entry of entries) {
    const fields = ownRecord(entry);
    if (!exactFields(fields, ["contract", "toolSupport"]) ||
        fields.toolSupport !== "supported" && fields.toolSupport !== "unsupported") {
      throw new Error("Each task registration needs a contract and owner-set support status.");
    }
    const contract = normalizeContract(fields.contract);
    const id = key(contract.taskKind, contract.version);
    if (Object.hasOwn(registry, id)) throw new Error("Duplicate task kind and version in the owner registry.");
    registry[id] = Object.freeze({ contract, toolSupport: fields.toolSupport });
  }
  return Object.freeze(registry);
}

/** Resolve only an exact owner-selected contract. Never infer task intent from prompts or Worker output. */
export function resolveOwnerTaskChoice(registry: InternalToolTaskRegistry, choice: unknown): OwnerTaskChoiceResult {
  if (!registry || typeof registry !== "object" || Array.isArray(registry)) return { kind: "held", reason: "invalid-registry" };
  let contract: InternalToolTaskContract;
  try {
    const fields = ownRecord(choice);
    if (!exactFields(fields, choiceFields)) return { kind: "held", reason: "invalid-choice" };
    contract = normalizeContract(fields);
  } catch { return { kind: "held", reason: "invalid-choice" }; }

  const id = key(contract.taskKind, contract.version);
  if (!Object.hasOwn(registry, id)) return { kind: "held", reason: "unregistered-task" };
  let registration: InternalToolTaskRegistration;
  try {
    const fields = ownRecord(registry[id]);
    if (!exactFields(fields, ["contract", "toolSupport"]) ||
        fields.toolSupport !== "supported" && fields.toolSupport !== "unsupported") {
      return { kind: "held", reason: "invalid-registry" };
    }
    registration = Object.freeze({
      contract: normalizeContract(fields.contract),
      toolSupport: fields.toolSupport,
    });
  } catch { return { kind: "held", reason: "invalid-registry" }; }
  if (key(registration.contract.taskKind, registration.contract.version) !== id) {
    return { kind: "held", reason: "invalid-registry" };
  }
  if (registration.contract.inputSchemaDigest !== contract.inputSchemaDigest ||
      registration.contract.outputSchemaDigest !== contract.outputSchemaDigest ||
      registration.contract.scopeClass !== contract.scopeClass || registration.contract.deterministic !== contract.deterministic ||
      registration.contract.effectClass !== contract.effectClass) {
    return { kind: "held", reason: "schema-mismatch" };
  }
  return {
    kind: "registered",
    contract: registration.contract,
    contractDigest: internalToolTaskContractDigest(registration.contract),
    toolSupport: registration.toolSupport,
  };
}

export function internalToolTaskContractDigest(value: unknown): string {
  return hash(JSON.stringify(normalizeContract(value)));
}

const schemaDigest = (schema: string) => hash(schema);

/** Canonical owner-registered task contracts shared by nomination and capability-gap evidence. */
export const SUPPLIER_CATALOG_COMPARISON_TASK_CONTRACT: InternalToolTaskContract = Object.freeze({
  taskKind: "supplier-catalog-comparison",
  version: 2,
  inputSchemaDigest: schemaDigest("mako.catalog-map.v1:{sku:string[1..80],cents:integer>=0};before,after"),
  outputSchemaDigest: schemaDigest("mako.catalog-diff.v1:array<{sku:string,beforeCents:integer|null,afterCents:integer|null}>"),
  scopeClass: "business-internal",
  deterministic: true,
  effectClass: "read-only-transform",
});

export const SUPPLIER_CATALOG_PRICE_RANKING_TASK_CONTRACT: InternalToolTaskContract = Object.freeze({
  taskKind: "supplier-catalog-price-ranking",
  version: 1,
  inputSchemaDigest: schemaDigest("mako.catalog-map.v1:{sku:string[1..80],cents:integer>=0};catalog"),
  outputSchemaDigest: schemaDigest("mako.catalog-price-ranking.v1:array<{sku:string,cents:integer>=0}>;cents-ascending-sku-tiebreak"),
  scopeClass: "business-internal",
  deterministic: true,
  effectClass: "read-only-transform",
});

export const SUPPLIER_CATALOG_PRICE_SUMMARY_TASK_CONTRACT: InternalToolTaskContract = Object.freeze({
  taskKind: "supplier-catalog-price-summary",
  version: 1,
  inputSchemaDigest: schemaDigest("mako.catalog-map.v1:{sku:string[1..80],cents:integer>=0};catalog"),
  outputSchemaDigest: schemaDigest("mako.catalog-price-summary.v1:{count:integer,minCents:integer|null,maxCents:integer|null,totalCents:integer}"),
  scopeClass: "business-internal",
  deterministic: true,
  effectClass: "read-only-transform",
});

/** Status is owner-registered metadata; registration itself grants no execution authority. */
export const INTERNAL_TOOL_TASK_REGISTRY = createInternalToolTaskRegistry([
  { contract: SUPPLIER_CATALOG_COMPARISON_TASK_CONTRACT, toolSupport: "supported" },
  { contract: SUPPLIER_CATALOG_PRICE_RANKING_TASK_CONTRACT, toolSupport: "unsupported" },
  { contract: SUPPLIER_CATALOG_PRICE_SUMMARY_TASK_CONTRACT, toolSupport: "unsupported" },
]);
