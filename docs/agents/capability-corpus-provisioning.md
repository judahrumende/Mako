# Signed Agent capability corpus provisioning

Capability scopes are observed from real Business work admission. A pack can be
provisioned only for an exact scope already present in the Agent's local state
database. The command also checks the local Agent identity, approved unattended
provider and model, policy revision, current Business membership, commercial
operation and worker lock.

Use `business-work-v1` for prompt-only work. For contracted work, the
`business-work-v2` scope binds the prompt to the plan, unit, accepted inputs,
dependencies, merge criteria, helper tasks, file permissions, concurrency limit,
and final output path. If the contract changes, sign a fresh pack for the new
observed scope. A prompt-only pack cannot qualify contracted work.

## Signed pack

The release process supplies a JSON file with exactly these top-level fields:

```json
{
  "scope": {
    "agentId": "worker-id",
    "businessId": "business-id",
    "task": "customer:reply",
    "capabilityVersion": "business-work-v1:...",
    "riskClass": "customer",
    "policyVersion": "...",
    "dataRevision": "...",
    "route": "business-work",
    "provider": "openai",
    "model": "gpt-6-luna"
  },
  "cases": [],
  "sourceReference": "release:capability-corpus-v1",
  "signature": "base64-ed25519-signature"
}
```

`cases` contains the complete 50 case records: 30 regression and 20 sealed,
with unique IDs, risk groups, prompts, expected SHA-256 digests and suite-matched
provenance. The Ed25519 signature covers the canonical exact scope, normalized
corpus digest and source reference. The public key is configured locally through
`ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY`; the private signing key stays in the
release process and is never copied to the fleet.

## Provisioning

Set the trusted release public key and run:

```sh
ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY="$(cat release-public-key.pem)" \
  pnpm capability:provision -- --agent worker-id --pack /path/to/signed-pack.json
```

The command reports only the Agent and provisioning result. Invalid signatures,
changed scope identity, retired scopes, changed policy or unavailable current
Business authority fail before corpus data is added. Repeating the same signed
pack is idempotent; replacing a registered corpus requires a new exact scope.

Provisioning does not qualify an Agent. The running commercial review scheduler
will assess due trusted scopes through its worker lock and existing provider
reservation path. Fixture assessments remain shadow evidence. Production
limited status still requires a passing live assessment, and customer or
financial work still requires 20 distinct accepted, settled, unreversed
outcomes, complete attributable costs, at most one Owner correction and
positive reconciled net.

When a data, policy or capability revision replaces an earlier scope, sign a
pack for the new exact scope and retire the prior scope in the same provisioning
command:

```sh
pnpm capability:provision -- --agent worker-id --pack /path/to/new-pack.json \
  --replace <prior-scope-sha256> --reason "The customer data revision changed."
```

The replacement must retain the same Agent, Business, task and risk class. The
older scope becomes retired and the new scope starts from its own private
lifecycle with no transferred assessment or outcome evidence.
