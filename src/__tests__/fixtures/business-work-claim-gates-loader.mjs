const teamDispatch = new URL("../../commerce/team-dispatch.ts", import.meta.url).href;
const commercialStore = new URL("../../commerce/commercial-store.ts", import.meta.url).href;

const fixtures = new Map([
  ["./commercial-mandate.ts", `export function commercialEnabled() { return true; } export { operationStore } from "${commercialStore}";`],
  ["./growth-service.ts", `export function growthWorkerActive() { return true; }`],
  ["../inference/openai-session.ts", `export function openAiStatus() { return { connected: true }; }`],
]);

export async function resolve(specifier, context, nextResolve) {
  if (context.parentURL === teamDispatch && fixtures.has(specifier)) {
    return { url: `data:text/javascript,${encodeURIComponent(fixtures.get(specifier))}`, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
