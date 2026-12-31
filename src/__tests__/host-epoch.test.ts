import { fork, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { initialize, signed, type Envelope, type Request } from "./fixtures/host-epoch.js";

const children = new Set<ChildProcess>();
const cleanup: (() => void)[] = [];
async function stop(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) {
    const done = once(child, "exit");
    child.kill("SIGKILL");
    await done;
  }
  children.delete(child);
}
afterEach(async () => {
  await Promise.all([...children].map(stop));
  for (const close of cleanup.splice(0)) close();
});

async function start(file: string) {
  const child = fork("src/__tests__/fixtures/host-epoch-child.ts", [file], {
    execArgv: ["--import", "tsx"], env: { PATH: process.env.PATH }, stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  children.add(child);
  const [ready] = await once(child, "message");
  expect(ready).toEqual({ ready: true });
  return child;
}

// One outstanding request per channel. A disconnected transport cannot
// provide a decision, even when the caller remembers a previously valid lease.
async function send(child: ChildProcess, envelope: Envelope, crash = false) {
  if (!child.connected) return "held";
  const reply = once(child, crash ? "exit" : "message");
  child.send({ envelope, crash });
  const [result, signal] = await reply;
  if (crash) {
    expect(signal).toBe("SIGKILL");
    return "lost";
  }
  return result.decision;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mako-epoch-"));
  const file = join(root, "authority.db");
  const hosts = ["a", "b", "c"].map((bootId, i) => {
    const keys = generateKeyPairSync("ed25519");
    const identity = { hostId: i === 2 ? "standby" : "primary", bootId };
    return {
      ...identity, pem: keys.publicKey.export({ format: "pem", type: "spki" }).toString(),
      request(action: Request["action"], epoch: number, at: number, operationId?: string, digest = "a".repeat(64)) {
        return signed({ ...identity, action, epoch, at, operationId, digest: operationId ? digest : undefined }, keys.privateKey);
      },
    };
  });
  const db = initialize(file, hosts);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true }); });
  function clock(now: number | null, healthy = 1) {
    db.prepare("UPDATE authority SET now=?,healthy=?").run(now, healthy);
  }
  return { file, db, clock, hosts };
}

it("serializes competing signed hosts and simultaneous retries in two coordinator processes", async () => {
  const { file, hosts: [a,, b] } = fixture();
  const [left, right] = await Promise.all([start(file), start(file)]);
  expect(left.pid).not.toBe(right.pid);
  expect(await Promise.all([send(left, a.request("probe", 0, 0)), send(right, b.request("probe", 0, 0))]))
    .toEqual(["recorded", "recorded"]);
  const race = await Promise.all([send(left, a.request("acquire", 0, 0)), send(right, b.request("acquire", 0, 0))]);
  expect([...race].sort()).toEqual([1, "held"]);
  const [winner, loser] = race[0] === 1 ? [a, b] : [b, a];
  expect(await send(left, loser.request("admit", 1, 0, "attempt"))).toBe("held");
  const retry = winner.request("admit", 1, 0, "attempt");
  const outcomes = await Promise.all([send(left, retry), send(right, retry)]);
  expect(outcomes).toContainEqual(expect.objectContaining({ epoch: 1, operationId: "attempt" }));
  expect(outcomes).toContain("reconcile");
  expect(await send(left, winner.request("commit", 1, 0, "attempt", "f".repeat(64)))).toBe("held");
  expect(await send(right, winner.request("commit", 1, 0, "attempt"))).toBe("confirmed");
  expect(await send(left, winner.request("commit", 1, 0, "attempt"))).toBe("held");
});

it("recovers a lost admission after a hard crash and fences the old boot at the write boundary", async () => {
  const { file, hosts: [a, b, c], db, clock } = fixture();
  const first = await start(file);
  expect(await send(first, a.request("probe", 0, 0))).toBe("recorded");
  expect(await send(first, a.request("acquire", 0, 0))).toBe(1);
  expect(await send(first, a.request("admit", 1, 0, "original"), true)).toBe("lost");
  expect(await send(first, a.request("admit", 1, 0, "offline"))).toBe("held");
  const second = await start(file);
  expect(await send(second, a.request("admit", 1, 0, "original"))).toBe("reconcile");
  clock(90_000);
  expect(await send(second, b.request("probe", 1, 90_000))).toBe("recorded");
  expect(await send(second, b.request("acquire", 1, 90_000))).toBe("held");
  clock(179_999);
  expect(await send(second, b.request("probe", 1, 179_999))).toBe("recorded");
  expect(await send(second, b.request("acquire", 1, 179_999))).toBe("held");
  clock(180_000);
  expect(await send(second, b.request("acquire", 1, 180_000))).toBe(2);
  await stop(second);
  const third = await start(file);
  for (const host of [a,b]) {
    expect(await send(third, host.request("commit", 1, 180_000, "original"))).toBe("held");
    expect(await send(third, host.request("commit", 2, 180_000, "original"))).toBe("held");
  }
  expect(await send(third, a.request("probe", 2, 180_000))).toBe("held");
  expect(await send(third, b.request("admit", 2, 180_000, "original"))).toBe("reconcile");
  expect(db.prepare("SELECT * FROM intents").all()).toEqual([{ hostId: a.hostId, bootId: a.bootId,
    epoch: 1, operationId: "original", digest: "a".repeat(64), outcome: "uncertain" }]);
  clock(360_000);
  expect(await send(third, c.request("probe", 2, 360_000))).toBe("recorded");
  expect(await send(third, c.request("acquire", 2, 360_000))).toBe(3);
});

it("requires signed probes, fresh renewal and a healthy non-regressing clock", async () => {
  const { file, hosts: [a,b], clock, db } = fixture();
  const child = await start(file);
  const first = a.request("probe", 0, 0);
  expect(await send(child, { ...first, signature: b.request("probe", 0, 0).signature })).toBe("held");
  expect(await send(child, a.request("acquire", 0, 0))).toBe("held");
  expect(await send(child, first)).toBe("recorded");
  expect(await send(child, first)).toBe("held");
  expect(await send(child, a.request("acquire", 0, 0))).toBe(1);
  expect(db.prepare("SELECT expires FROM authority").pluck().get()).toBe(90_000);
  for (const now of [30_000,60_000,90_000]) {
    clock(now);
    expect(await send(child, a.request("admit", 1, now, "late"))).toBe("held");
    if (now === 60_000) {
      expect(await send(child, first)).toBe("held");
      expect(await send(child, a.request("renew", 1, now))).toBe("held");
      expect(await send(child, a.request("probe", 1, now))).toBe("recorded");
    }
    expect(await send(child, a.request("renew", 1, now))).toBe(1);
    expect(db.prepare("SELECT expires FROM authority").pluck().get()).toBe(now + 90_000);
  }
  const probes = db.prepare("SELECT * FROM probes ORDER BY at").all() as (Envelope & { at: number })[];
  expect(probes.map(p => p.at)).toEqual([0,60_000]);
  for (const p of probes) expect(verify(null, Buffer.from(p.body), a.pem, Buffer.from(p.signature,"base64"))).toBe(true);
  clock(null);
  expect(await send(child, a.request("admit", 1, 90_000, "unknown"))).toBe("held");
  clock(89_999);
  expect(await send(child, a.request("admit", 1, 89_999, "rollback"))).toBe("held");
  clock(180_000);
  expect(await send(child, a.request("probe", 1, 180_000))).toBe("recorded");
  expect(await send(child, a.request("renew", 1, 180_000))).toBe("held");
  expect(db.prepare("SELECT COUNT(*) FROM intents").pluck().get()).toBe(0);
});

it("does not count an interval of unknown coordinator health as missed probes", async () => {
  const { file, hosts: [a,b], clock } = fixture();
  const child = await start(file);
  expect(await send(child, a.request("probe", 0, 0))).toBe("recorded");
  expect(await send(child, a.request("acquire", 0, 0))).toBe(1);
  clock(null, 0);
  expect(await send(child, a.request("renew", 1, 30_000))).toBe("held");
  clock(180_000);
  expect(await send(child, b.request("probe", 1, 180_000))).toBe("recorded");
  expect(await send(child, b.request("acquire", 1, 180_000))).toBe("held");
  clock(360_000);
  expect(await send(child, b.request("probe", 1, 360_000))).toBe("recorded");
  expect(await send(child, b.request("acquire", 1, 360_000))).toBe(2);
});

it("cuts one IPC path while another process fences a delayed request after promotion", async () => {
  const { file, hosts: [a,, b], clock, db } = fixture();
  const [primary, standby] = await Promise.all([start(file), start(file)]);
  expect(await send(primary, a.request("probe", 0, 0))).toBe("recorded");
  expect(await send(primary, a.request("acquire", 0, 0))).toBe(1);
  const delayed = a.request("admit", 1, 0, "partition");
  const disconnected = once(primary, "disconnect");
  primary.disconnect();
  await disconnected;
  expect(await send(primary, delayed)).toBe("held");
  expect(await send(standby, b.request("probe", 1, 0))).toBe("recorded");
  expect(await send(standby, b.request("acquire", 1, 0))).toBe("held");
  clock(180_000);
  expect(await send(standby, b.request("probe", 1, 180_000))).toBe("recorded");
  expect(await send(standby, b.request("acquire", 1, 180_000))).toBe(2);
  const restored = await start(file);
  expect(await send(restored, delayed)).toBe("held");
  expect(await send(restored, a.request("admit", 2, 180_000, "partition"))).toBe("held");
  expect(await send(standby, b.request("admit", 2, 180_000, "partition"))).toMatchObject({ epoch: 2 });
  expect(db.prepare("SELECT epoch FROM intents").pluck().all()).toEqual([2]);
});
