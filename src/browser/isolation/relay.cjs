const net = require("node:net");
const fs = require("node:fs");
if (!fs.existsSync("/tmp/ready")) process.exit(1);
const socket = net.connect(9222, "127.0.0.1");
socket.on("connect", () => { process.stdin.pipe(socket); socket.pipe(process.stdout); });
socket.on("error", () => process.exit(1));
socket.on("close", () => process.exit(0));
