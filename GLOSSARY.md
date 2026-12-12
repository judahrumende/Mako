# Archipelago

Archipelago is a private local workspace for a fleet of agents that seeks to earn revenue on behalf of its owner.

## Language

**Owner**:
The person on whose behalf the fleet operates and who establishes its authority. The **Chief of Staff** handles routine operations.

**Chief of Staff**:
The agent responsible for operating the fleet on behalf of the **Owner**, coordinating and assigning work to **Workers**.

**Autopilot**:
The fleet's ongoing effort to earn revenue under the authority established by the **Owner**, with routine operations handled by the **Chief of Staff** and exceptions requiring an **Owner decision** surfaced to the owner.

**Autopilot pause**:
A fleet-wide suspension of new work that leaves the status of work already in progress independently observable.

**Worker**:
An independent agent responsible for its own **Business**. It reports to the **Chief of Staff** and has its own conversations, memory, and workspace.

**Business**:
An operation owned by one **Worker**, with revenue, expenses, and performance attributed to that worker.

**Business model**:
How a **Business** expects to earn revenue: what it sells, who pays, and how it charges.

**Delegation**:
An assignment from the **Chief of Staff** to a **Worker**, subject to the worker's permissions and spending limits.

**Delegation lineage**:
The recorded relationship between a **Delegation**, its linked revisions and direct owner instructions. Each turn retains its own identity and observed outcome, linked to the original **Conversation**.

**Subagent**:
A temporary helper spawned by the **Chief of Staff** or a **Worker** for a specific task. It inherits its parent's permissions and spending limits; its work and costs belong to its parent.

**Subagent result collection**:
The handoff of a **Subagent**'s recorded outcome to its parent **Job**. A completed Subagent does not establish that the parent has received or incorporated the result.

**Conversation**:
A persistent exchange of messages among the owner or agents within a **Work session**, including associated work, results, blockers, and outstanding actions.

**Conversation submission**:
An owner's attempt to add a message to a **Conversation**, retaining one message identity until admission or a definite rejection is established.

**Conversation admission**:
The durable acceptance of a message into a **Conversation**, with its **Work session** and associated queued work or recorded blocker. Admission does not establish that work has run or that a response has been committed.

**Conversation recovery**:
Resolving the uncertain outcome of a **Conversation submission** using its original message identity, without creating a duplicate message.

**Work session**:
A period of related work that remains open while associated work is active. Unrelated work or a later session starts a new **Conversation**, even when the later work continues an earlier task.

**Job**:
An agent's recorded piece of work, with its instructions, status, and actual result or blocker.

**Job execution evidence**:
Recorded facts about a **Job**'s execution, including its activity, provider attempts, outputs, **Sources**, and **Subagent** work. Its availability and freshness are distinct from the Job's recorded status.

**Active agent**:
An agent with fresh **Job execution evidence** confirming that work is in progress. Availability or a queued **Job** alone does not qualify.

**Owner resolution**:
An owner's recorded disposition of a **Job** that does not establish that an agent committed a response.

**Agent memory**:
An agent's retained knowledge of its prior conversations and work, available across work sessions.

**Source**:
A record of information discovered, accessed, or referenced during work, with evidence of how the agent encountered or used it.

**Connector**:
An authorized connection to an external service available to an agent, with a defined access scope and recorded usage.

**Shared mailbox**:
A connected Gmail account available to the fleet. Each active email thread has a responsible agent to prevent conflicting replies.

**Workspace file**:
An actual file within an agent's workspace, distinct from a text response or a job result.

**Owner decision**:
An action that requires the owner's approval before an agent can proceed.

**Approved model spending policy**:
The owner's authorization of an agent's model usage and applicable monetary spending limits. Subscription allowances, reserved paid requests, estimated charges, and confirmed charges are distinct facts.

**Confirmed revenue**:
Customer receipts with verified settlement that have not been reversed.

**Tracked funds**:
Recorded starting funds plus later deposits and **Confirmed revenue**, less withdrawals and recorded paid expenses in the same currency. This figure is distinct from a bank balance and **Profit**.

**Funds performance**:
The change in **Tracked funds** over a period, excluding the effect of deposits and withdrawals. An **Owner** deposit of $500 and $50 in **Confirmed revenue** with no expenses yield $50 in funds performance.

**Profit**:
Revenue less applicable expenses on a reconciled accounting and currency basis. It is unknown when required evidence is missing.
