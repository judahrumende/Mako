// A single admitted worker must be able to finish if host pressure temporarily
// reduces dispatch capacity. Once overlap is seen, the verifier controls release.
export async function waitForFleetOverlap(overlap, waitMs) {
  let timer;
  try {
    return await Promise.race([
      overlap.then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), waitMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
