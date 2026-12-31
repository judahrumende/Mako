import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { privateRead } from "../inference/chatgpt-session.js";

const keyName = "owner-receipt-selection.key";
const keyLength = 32;
const temporaryPrefix = ".owner-receipt-selection-";

function removeAbandonedPublishLink(directory: string, keyPath: string) {
  const keyInfo = fs.lstatSync(keyPath, { throwIfNoEntry: false });
  if (!keyInfo?.isFile() || keyInfo.uid !== process.getuid?.() || (keyInfo.mode & 0o077) !== 0) return;
  for (const name of fs.readdirSync(directory).filter(item => item.startsWith(temporaryPrefix))) {
    const candidate = path.join(directory, name);
    const info = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (info?.isFile() && info.dev === keyInfo.dev && info.ino === keyInfo.ino) fs.unlinkSync(candidate);
  }
}

function selectionKey() {
  const directory = fleetDirectory();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const readStored = () => {
    const file = path.join(directory, keyName);
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const stored = privateRead(keyName);
        if (stored) return stored;
        return undefined;
      } catch (error) {
        const info = fs.lstatSync(file, { throwIfNoEntry: false });
        const publishing = info?.isFile() && info.nlink === 2 && info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
        if (!publishing || !(error instanceof Error) || !error.message.includes("storage is not private")) throw error;
        removeAbandonedPublishLink(directory, file);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
      }
    }
    throw new Error("Receipt selection key is unavailable.");
  };
  let stored = readStored();
  if (!stored) {
    const key = randomBytes(keyLength).toString("base64url");
    const temporary = path.join(directory, `${temporaryPrefix}${process.pid}-${randomBytes(8).toString("hex")}`);
    try {
      fs.writeFileSync(temporary, key, { mode: 0o600, flag: "wx", flush: true });
      try {
        fs.linkSync(temporary, path.join(directory, keyName));
        stored = key;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    if (!stored) stored = readStored();
  }
  const key = Buffer.from(stored ?? "", "base64url");
  if (key.length !== keyLength || key.toString("base64url") !== stored) throw new Error("Receipt selection key is unavailable.");
  return key;
}

export function ownerReceiptSelectionId(agent: string, reference: string) {
  return createHmac("sha256", selectionKey()).update(`mako-owner-receipt\0${agent}\0${reference}`).digest("base64url");
}

export function matchesOwnerReceiptSelection(id: string, agent: string, reference: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(id)) return false;
  const expected = Buffer.from(ownerReceiptSelectionId(agent, reference));
  const provided = Buffer.from(id);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}
