const fs = require("node:fs");
const path = require("node:path");
const { syncBuiltinESMExports } = require("node:module");

const targetDirectory = path.resolve(process.env.MAKO_TEST_DROP_WAKE_DIR || "");
const logPath = process.env.MAKO_TEST_DROP_WAKE_LOG;
if (!targetDirectory || !logPath) throw new Error("Missing dispatch-wake fault fixture paths.");

const originalWatch = fs.watch;
let dropped = false;
fs.watch = function watch(directory, options, callback) {
  const listener = typeof options === "function" ? options : callback;
  if (path.resolve(directory) !== targetDirectory || typeof listener !== "function") {
    return Reflect.apply(originalWatch, this, arguments);
  }
  const wrapped = (event, filename) => {
    if (filename?.toString() === ".dispatch-wake") {
      if (!dropped) {
        dropped = true;
        fs.writeFileSync(logPath, `${event}:${filename.toString()}`, { flag: "wx", mode: 0o600 });
      }
      return;
    }
    listener(event, filename);
  };
  return typeof options === "function"
    ? originalWatch.call(this, directory, wrapped)
    : originalWatch.call(this, directory, options, wrapped);
};
syncBuiltinESMExports();
