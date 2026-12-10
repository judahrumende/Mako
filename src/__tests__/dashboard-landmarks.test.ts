import { describe, expect, it } from "vitest";
import { placeLandmarks, type CompletedWorkspaceTask } from "../dashboard/landmarks.js";

describe("workspace landmarks", () => {
  it("assigns the fixed asset for each completed work type", () => {
    const cases = {
      catalog: "market-stall",
      article: "print-shop",
      website: "storefront",
      fair: "ferris-wheel",
      other: "workshop",
    } as const;

    for (const work of Object.keys(cases) as (keyof typeof cases)[]) {
      const task = { taskId: "complete-1", work, label: "Completed work" };
      expect(placeLandmarks("workspace-1", [task])).toEqual([{
        workspaceId: "workspace-1", taskId: task.taskId, assetKey: cases[work], slot: 0, label: task.label,
      }]);
    }
  });

  it("keeps a stable slot when completions repeat or update prior work", () => {
    const original: CompletedWorkspaceTask = { taskId: "launch", work: "website", label: "Shop launched" };
    const update: CompletedWorkspaceTask = { taskId: "pages", work: "other", label: "Shop expanded", addsToTaskId: "launch" };
    const followup: CompletedWorkspaceTask = { taskId: "checkout", work: "other", label: "Checkout added", addsToTaskId: "pages" };
    const other: CompletedWorkspaceTask = { taskId: "catalog", work: "catalog", label: "Catalog finished" };

    expect(placeLandmarks("workspace-1", [original, original, update, followup, update, other])).toEqual([
      { workspaceId: "workspace-1", taskId: "launch", assetKey: "storefront", slot: 0, label: "Checkout added" },
      { workspaceId: "workspace-1", taskId: "catalog", assetKey: "market-stall", slot: 1, label: "Catalog finished" },
    ]);
  });

  it("keeps occupied slots and can update them after the island fills", () => {
    const tasks: CompletedWorkspaceTask[] = Array.from({ length: 5 }, (_, i) => ({
      taskId: String(i), work: "other", label: `Completed task ${i}`,
    }));
    tasks.push({ taskId: "update", work: "other", label: "Workshop updated", addsToTaskId: "0" });
    const landmarks = placeLandmarks("workspace-1", tasks);
    expect(landmarks.map(({ taskId, slot }) => [taskId, slot])).toEqual([["0", 0], ["1", 1], ["2", 2], ["3", 3]]);
    expect(landmarks[0]?.label).toBe("Workshop updated");
  });
});
