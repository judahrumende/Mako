import { execFile, execFileSync } from "node:child_process";
import { networkInterfaces } from "node:os";

export interface Network {
  online(): boolean;
  watch(change: () => void): () => void;
  notify(resume: () => void): void;
}

function hasRoute() {
  if (process.platform !== "darwin") {
    return Object.values(networkInterfaces()).some(items => items?.some(item => !item.internal));
  }
  for (const address of ["0.0.0.0", "::"]) {
    try {
      const route = execFileSync("/usr/sbin/scutil", ["-r", address], { encoding: "utf8", timeout: 1000 });
      if (/^Reachable\b/.test(route.trim())) return true;
    } catch { continue; }
  }
  return false;
}

const notification = `
ObjC.import("AppKit");
const id = $.NSUUID.UUID.UUIDString;
let answer = "";
ObjC.registerSubclass({
  name: "ArchipelagoNotification",
  methods: {
    "userNotificationCenter:didActivateNotification:": {
      types: ["void", ["id", "id"]],
      implementation: function(center, item) {
        if (id.isEqualToString(item.identifier)) answer = item.activationType === 2 ? "continue" : "dismiss";
      }
    }
  }
});
const delegate = $.ArchipelagoNotification.alloc.init;
const center = $.NSUserNotificationCenter.defaultUserNotificationCenter;
center.delegate = delegate;
const note = $.NSUserNotification.alloc.init;
note.identifier = id;
note.title = "Archipelago is back online";
note.informativeText = "Continue eligible work? Other pauses stay in place.";
note.hasActionButton = true;
note.actionButtonTitle = "Continue";
center.deliverNotification(note);
const until = Date.now() + 300000;
while (!answer && Date.now() < until) {
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.25));
}
center.removeDeliveredNotification(note);
answer;`;

export const systemNetwork: Network = {
  online: hasRoute,
  watch(change) {
    const timer = setInterval(change, 3000);
    timer.unref();
    return () => clearInterval(timer);
  },
  notify(resume) {
    if (process.platform !== "darwin") return;
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", notification], { timeout: 310_000 },
      (error, result) => { if (!error && result.trim() === "continue") resume(); });
  },
};
