import type { ConversationTool } from "./conversation-tools.js";

type Outcome = { subagentId: string; result: string } | { subagentId: string; error: unknown };

export class BackgroundSubagents {
  private pending = new Map<string, Promise<Outcome>>();
  private ready = new Map<string, Outcome>();
  private failure?: { error: unknown };

  get hasUncollected() { return this.pending.size > 0; }

  start(subagentId: string, execute: () => Promise<string>) {
    const completion = execute().then(
      result => ({ subagentId, result }),
      error => ({ subagentId, error }),
    ).then(outcome => {
      this.ready.set(subagentId, outcome);
      if ("error" in outcome) this.failure ??= outcome;
      return outcome;
    });
    this.pending.set(subagentId, completion);
    return JSON.stringify({ subagentId, status: "accepted", message: "Background work accepted, not a result. Collect its actual outcome." });
  }

  throwIfFailed() {
    if (this.failure) throw this.failure.error;
  }

  async drain() {
    await Promise.all(this.pending.values());
  }

  readonly collectTool: ConversationTool = {
    definition: { type: "function", function: {
      name: "collect_subagent",
      description: "Wait for and receive the next completed uncollected background helper, or the exact accepted subagentId. Returns its actual outcome, not an acknowledgement. Does not wait for unrelated helpers. Collect every accepted helper before your final answer.",
      parameters: { type: "object", additionalProperties: false, properties: { subagentId: { type: "string" } } },
    } },
    advertised: true,
    run: async raw => {
      let id: string | undefined;
      try {
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== "object" || Array.isArray(value) ||
            Object.keys(value).some(key => key !== "subagentId")) throw new Error();
        if ("subagentId" in value) {
          if (typeof value.subagentId !== "string" || !value.subagentId) throw new Error();
          id = value.subagentId;
        }
      } catch { return "Expected an optional exact accepted subagentId."; }
      const requested = id === undefined ? undefined : this.pending.get(id);
      if (id !== undefined && !requested) return "No uncollected background helper with that ID in this job.";
      if (!this.pending.size) return "No uncollected background helpers in this job.";
      const outcome = requested ? await requested
        : this.ready.values().next().value ?? await Promise.race(this.pending.values());
      this.pending.delete(outcome.subagentId);
      this.ready.delete(outcome.subagentId);
      if ("error" in outcome) throw outcome.error;
      return outcome.result;
    },
  };
}
