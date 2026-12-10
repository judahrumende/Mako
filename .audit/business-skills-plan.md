# Add role-based skills and workflow learning to Archipelago

Use the [ranked catalog](business-skills-catalog.md) to choose a small set of skills for each business role. Archipelago should select skills for a job, load their instructions as needed, and learn from recurring work that passes an independent check. Verify the catalog and runtime separately. A useful skill can improve the work. It cannot reproduce another operator's audience, contracts, or revenue.

## Research and current behavior

The [catalog CSV](business-skills-catalog.csv) has 100 candidates for each of the 17 methods in the earnings research. Each method has five roles. Each role has six core skills, eight specialist skills, and six supporting skills. Rank orders the practical coverage in each role. It does not measure popularity, quality improvement, or earnings. Sources are GitHub manifests checked at the commits in [the source lock](business-skills-sources.txt). The GitHub link and SHA-256 refer to `SKILL.md`, not the entire skill bundle. Upstream descriptions are data. The catalog gives no provider credentials, license clearance, or deployment approval. A missing `license` field means check the repository and any package-level terms before using or redistributing the skill.

The shortlist prioritizes capabilities used in the reported businesses. Examples include a CLI or tool interface and subscription billing for Postiz, hosted provision and support for Heyron, metering for CreativeClaw, sales reporting for Alex Finn's directory, and a reproducible demo for a game jam. These are workflow matches. There is no evidence that those operators used these exact `SKILL.md` files.

The installed Hermes agent is v0.21.0, based on upstream `b250c15e`, with local commit `13e72fb2`. REA ran the actual Python skill functions against a disposable Hermes home. It confirmed that the index and `skills_list` show a description without the instructions, `skill_view` loads the body without the reference contents, a separate call reads the reference, and `skill_manage` stages a write when `skills.write_approval` is enabled. The new skill did not enter the active directory. The fixture made no model calls. It did not test whether a live model selects the best skill.

- Runtime evidence: `ev_b0dab447762f548e4590650238f24a393f9c6f08c3e8026f9cfdf9ba6ddd852e`. [Hermes skills documentation](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills).
- [Hermes prompt builder](https://github.com/NousResearch/hermes-agent/blob/b250c15e/agent/prompt_builder.py#L1183) builds the compact index and tells the model to call `skill_view`. [Skill loading](https://github.com/NousResearch/hermes-agent/blob/b250c15e/tools/skills_tool.py#L519) handles bodies and references and checks environment and platform in discovery. [Background review](https://github.com/NousResearch/hermes-agent/blob/b250c15e/agent/background_review.py#L368) asks the model to update an existing skill for the class of work before it creates another skill. [Write management](https://github.com/NousResearch/hermes-agent/blob/b250c15e/tools/skill_manager_tool.py#L735) can stage changes for review. The latter two source findings do not establish how often the model learns successfully.
- [Archipelago's worker](../src/agent/worker.ts#L83) currently pins one learned workflow by schedule. [The local loop](../src/agent/local-loop.ts#L80) offers `save_workflow` for scheduled jobs, and adds the previously selected procedure to the initial model context. [The store](../src/agent/learned-skills.ts#L35) promotes a distinct draft after two jobs reported as verified and supports selecting or disabling versions. Its [artifact check](../src/agent/worker.ts#L15) confirms a file was written and is nonempty. It cannot judge accuracy, relevance, or customer acceptance. Workflow finish and job completion already run within the local loop's [outer transaction](../src/agent/local-loop.ts#L175).
- The current runtime's model tools operate on agent workspace files and goals. Skill text cannot add a shell, browse the web, query a merchant account, or pay a wallet. Those actions require separately configured tools or operator-run steps. Do not load instructions that promise capabilities the job lacks.

## Design

Keep one fleet catalog of reviewed, immutable GitHub skill packages. Give each business a distinct role assignment and each role an allowlist. A job carries `businessId`, `roleId`, and `taskKind` chosen by the operator, schedule, or order configuration. These are optional for existing jobs. Free-form customer text never assigns a role or a tool. A role marked `owner` can be assigned to one agent for that business. Multiple agents may read the same accepted output as an explicit handoff. Do not assign the same skill to two roles in the same business. Across businesses, reuse the same canonical package rather than copying it into 17 directories.

| Record | Minimum fields and invariant |
|---|---|
| `SkillRevision` | Stable skill ID, upstream URL and commit, reviewed bundle hash, description, compatible tools, allowed references. An imported revision is read-only. |
| `BusinessRole` | Business ID, role ID, owning agent ID, owned task kinds, skill IDs, authorized tool profile. Only this role can select its specialty skills. |
| `JobSkillSelection` | Job ID, role ID, pinned IDs and revisions, selection reasons. Retries use the original revision and tool profile. A revoked revision stops a resumed job for review. |
| `WorkflowEvidence` | Job ID, task kind, input fingerprint, verifier version and verdict, output hash and skill revision if used. Deduplicate by job ID and count distinct inputs or periods. |
| `WorkflowDraft` | Agent ID, task kind, procedure, evidence IDs, current base revision, and state. States are draft, approved, rejected and retired. Approval creates a new immutable revision. |

For each new job, filter the catalog by assignment, installed revision, authorization, and tool compatibility. Offer the model a short index of ID, description and why it matched. Add `skills_list` and `skill_view` to the normal local worker loop. Use an operator-selected default for known task kinds. Let the model open task-specific skills when needed. Read a reference only when requested. Start with a maximum of three loaded procedures per job and twelve candidates in the index. On no match, run with the existing local tools and record the miss. Record versions, loaded references, selection reasons, verifier outcomes and costs without exposing customer content across agents.

Import approved bundles by exact commit and reviewed package hash. Keep import and promotion outside model-writable workspaces. Restrict references to files in the approved bundle. Reject absolute paths, path traversal, symlinks, ambiguous names, unsupported required capabilities and executable interpolation. Do not run bundled scripts during import, discovery or view. A future operator-enabled integration can expose a typed tool for a specific action. Job policy, not skill text, controls that tool. Unattended skills can produce drafts and approved local artifacts within budget. External publishing, negotiation commitments, orders, payments, and live trading require separate authorization. Keep method 16 in paper mode for the first rollout.

### Learn automatically without cloning skills

1. Keep `save_workflow` as the authoring entry point. Allow it for jobs with a trusted `taskKind` and verifier, including a paid report and other non-scheduled jobs once they opt in. Record structured steps and checks. Keep client names, credentials, file contents, and session transcripts out of drafts.
2. Wait for two completed jobs with distinct evidence for the same agent and task kind. Require each to pass an independent verifier. For a supplier report, check normalized SKU and unit matches, recalculate every change against the inputs, check source references and check the agreed output schema. File existence remains a preliminary check.
3. Generate a new draft automatically when both runs show a repeatable procedure. Use the existing workflow as the default base when one exists. Match by task kind and procedure fingerprint. Merge a new pitfall into the existing procedure, and suppress identical drafts. Record the evidence and completion with the same job state transaction so retries cannot promote twice.
4. Replay the draft against held-out inputs. Keep operator approval on for the first rollout. A business may later opt into automatic promotion for a specific read-only task kind after it has a stable verifier, a replay, and no new requested tools. Keep human approval for new capabilities, external side effects and shared publication.
5. Pin approved revisions to jobs, show the diff and evidence in the existing Skills dashboard, and support one-step rollback. Learning writes only to the owning agent's library. Share a good procedure only through an explicit fleet-catalog promotion.

### Example assignment for a paid app

| Agent assignment | Starts with | Owns |
|---|---|---|
| Product | `customer-research` | Buyer interviews, scope, acceptance criteria, pricing and launch plan. |
| Design and frontend | `frontend-design`, `vercel-react-best-practices` | Prototype, UI implementation and component behavior. These two skills may be split into design and implementation roles if different agents do the work. |
| Backend | `supabase-postgres-best-practices`, `graphql-schema` | Data model and the API contract. A service or billing specialist takes ownership of its own skills if the project needs that separation. |
| Testing and verification | `test-driven-development`, `verification-before-completion` | Automated tests and evidence of the user-facing result. Use `playwright-cli` only when browser tooling is authorized. The verifier does not sign off its own implementation. |
| Release and retention | `deploy-to-vercel`, `analytics` | Release preparation and measurement. Deployment remains an explicit operator action until a deployment tool is approved. |

The [catalog](business-skills-catalog.md) includes the other specialties and alternatives. Select the approved skills needed for the job from the 20 candidates for that role. The pilot accepts up to 12 assigned skills per agent and loads up to three skill bodies per job. For a small business, assigning multiple roles to one agent requires the later per-job routing change.

## Implementation sequence and acceptance

| Milestone | Change | Evidence to require before the next milestone |
|---|---|---|
| 1. Role-aware loading | Add manifest parsing and a read-only inventory under `src/skills/`. Add role and pinned revision fields at the job boundary. Extend `src/agent/local-loop.ts` with list and view tools. | One disposable CLI or dashboard job sees only its role's index. Instructions and references enter context only on the expected tool call. Unassigned agents cannot resolve the skill. Restart an in-flight job and check its revision. Existing jobs without role metadata still work. |
| 2. Verified recurring work | Extend `src/agent/learned-skills.ts`, `src/agent/worker.ts` and `src/state/jobs.ts` using the existing workflow and job stores. Pilot the supplier report with approved local input and test payment fixtures. | Run two accepted jobs, one nonempty wrong report, one replayed job ID, and a held-out third case. Only distinct verified jobs count. One candidate appears. On approval, the next job pins the new revision. Restart between verify and commit. Test rejection, rollback and revocation. No paid inference is needed for this gate. |
| 3. Inspect and manage | Extend the existing dashboard agent skill action and CLI. Add role assignment, revision provenance, reasons for skipped skills, pending diffs and rollback. | From the dashboard, review and approve a candidate, queue a real fixture job, verify the exact selected revision, then roll back. An agent cannot alter the fleet catalog or another agent's private skill. |
| 4. Validate quality and costs | Run equivalent jobs with no imported skill and with the applicable reviewed skill. Use the same model, task fixtures, tools and input variants. Record acceptance, factual errors, human corrections, time and provider cost. | For report jobs check totals and source citations. For SaaS jobs check acceptance tests, accessibility and payment test-mode cases. Keep a skill if it improves a stated dimension without breaking a required check. Cost, latency and quality claims need the measured comparison. |
| 5. Expand one role at a time | Review and pin the required skill packages, license and tool dependencies. Enable only the roles a live pilot needs. Introduce constrained connectors for external data and approved delivery. | One outside buyer accepts delivery and pays. Track margin after data, model, hosting, review and payment costs. Test repeat purchase before automating customer acquisition or expanding the catalog. |

Keep the dependency order. Start with one report workflow using approved local inputs. Run one paid-app fixture next to prove the same selection code separates five different specialties. Move to the other methods only when their prerequisites are in place. A release of the runtime and a confirmed customer sale are separate outcomes.

### First runtime slice

Two shapes fit the existing worker. Storing a copy of approved skill packages in every agent database would make retries independent of the fleet catalog, but would create multiple authorities for revocation and duplication. Use one operator-owned fleet manifest and content-addressed files instead. Give each pilot agent one role. Pin a fingerprint of that role's approved skills and report inputs per job in its database. If the fingerprint changes before a retry, pause for review rather than accepting a different instruction set. Phase 1 uses the existing worker entry points. Per-job routing for agents with multiple roles remains a later change.

For the learning pilot, use the existing workflow review action with a separate verified task key. Record distinct catalog inputs only after a correct artifact, and leave the generated revision inactive until the operator checks it. Other existing schedules retain their previous behavior. No integration adds tools beyond bounded skill reading.

The local pilot now implements this slice. See [Assign reviewed skills to a fleet role](../DOCUMENTATION.md#assign-reviewed-skills-to-a-fleet-role). The report verifier uses SKU-to-cents JSON inputs and independently checks every added, removed, and changed item. The published catalog remains a research artifact. The pilot does not import GitHub skills, select a role independently for each job, or connect to live sales services.

## Reproduce the catalog

Run from the checkout root. The Hermes archive uses the installed Git checkout to read the pinned upstream tree because the full remote snapshot exceeds the inventory's 64 MiB limit.

```sh
HERMES_SOURCE_CHECKOUT="$HOME/.hermes/hermes-agent" \
  xargs python3 .audit/business-skills-inventory.py \
  < .audit/business-skills-sources.txt > /path/to/skill-inventory.json
python3 .audit/business-skills-rank.py --csv /path/to/skill-inventory.json
python3 .audit/business-skills-rank.py --markdown /path/to/skill-inventory.json
```

The ranker preserves the six core picks per role in [`business-skills-roles.txt`](business-skills-roles.txt). It fills the specialist and supporting slots using the ordered pools in [`business-skills-expansion.txt`](business-skills-expansion.txt). Specialist slots cover work specific to the role, such as RevenueCat purchase state for app billing, Shopify returns for store operations, KDP for book publishing, and donor intake for fundraising. Supporting slots cover related work such as accessibility checks, reporting, cost review, and handoffs.

The ranker reserves the core picks, assigns the specialist slots before the supporting slots, and skips a name or file hash already owned by another role in the same method. It fails if a core pick repeats, a source manifest is missing from a configured pool when rebuilding the lock, or a role cannot fill its slots. Reuse across different methods is allowed. These checks verify catalog integrity. They do not certify the safety, licensing, or quality of an upstream skill.
