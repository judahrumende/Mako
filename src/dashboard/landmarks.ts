const assetByWork = {
  catalog: "market-stall",
  article: "print-shop",
  website: "storefront",
  fair: "ferris-wheel",
  other: "workshop",
} as const;

export interface CompletedWorkspaceTask {
  taskId: string;
  work: keyof typeof assetByWork;
  label: string;
  addsToTaskId?: string;
}

export interface Landmark {
  workspaceId: string;
  taskId: string;
  assetKey: (typeof assetByWork)[keyof typeof assetByWork];
  slot: number;
  label: string;
}

export const islandSites = [
  { x: 22, y: 29 },
  { x: 70, y: 17 },
  { x: 49, y: 63 },
] as const;

export const islandSlots = [
  { x: -4.5, y: 13 },
  { x: 4.5, y: 13 },
  { x: -2.25, y: 7 },
  { x: 6.75, y: 7 },
] as const;

export function placeLandmarks(workspaceId: string, tasks: readonly CompletedWorkspaceTask[]): Landmark[] {
  const landmarks: Landmark[] = [];
  const byTask = new Map<string, Landmark | undefined>();

  for (const task of tasks) {
    if (byTask.has(task.taskId)) continue;

    let landmark = task.addsToTaskId ? byTask.get(task.addsToTaskId) : undefined;
    if (landmark) {
      landmark.label = task.label;
    } else if (landmarks.length < islandSlots.length) {
      landmark = {
        workspaceId,
        taskId: task.taskId,
        assetKey: assetByWork[task.work] ?? "workshop",
        slot: landmarks.length,
        label: task.label,
      };
      landmarks.push(landmark);
    }
    byTask.set(task.taskId, landmark);
  }

  return landmarks;
}
