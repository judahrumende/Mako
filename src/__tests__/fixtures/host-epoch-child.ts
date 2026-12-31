import { handler, type Envelope } from "./host-epoch.js";

const decide = handler(process.argv[2]);
process.on("message", ({ envelope, crash }: { envelope: Envelope; crash: boolean }) => {
  try {
    const decision = decide(envelope);
    if (crash) process.kill(process.pid, "SIGKILL");
    process.send!({ decision });
  } catch {
    process.send!({ decision: "held" });
  }
});
process.send!({ ready: true });
