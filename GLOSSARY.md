# Archipelago

Archipelago is a private local workspace where an owner directs a fleet of agents and inspects their work.

## Language

**Chief of Staff**:
The agent responsible for coordinating the owner's work, assigning tasks to **Workers**, and overseeing the fleet.

**Worker**:
An independent agent responsible for its own **Business**. It reports to the **Chief of Staff** and has its own conversations, memory, and workspace.

**Business**:
An operation owned by one **Worker**, with revenue, expenses, and performance attributed to that worker.

**Delegation**:
An assignment from the **Chief of Staff** to a **Worker**, subject to the worker's permissions and spending limits.

**Subagent**:
A temporary helper spawned by the **Chief of Staff** or a **Worker** for a specific task. It inherits its parent's permissions and spending limits; its work and costs belong to its parent.

**Conversation**:
A persistent exchange of messages among the owner or agents within a **Work session**, including associated work, results, blockers, and outstanding actions.

**Work session**:
A period of related work that remains open while associated work is active. Unrelated work or a later session starts a new **Conversation**, even when the later work continues an earlier task.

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
