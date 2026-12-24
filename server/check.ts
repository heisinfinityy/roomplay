import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { statfs } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { WebSocket } from "ws";
import { CHUNK_BYTES, type RoomView, type ServerMessage } from "../shared/protocol.ts";
import { createApp } from "./app.ts";
import { loadConfig, type Config } from "./config.ts";
import { relayServers } from "./ice.ts";
import { newToken } from "./security.ts";
import { DiskStorage } from "./storage.ts";
import { Store } from "./store.ts";
import { askRelay, askStun } from "./stun.ts";

/**
 * Checks every part ROOMPLAY needs, one at a time, on the computer that will run it.
 * It uses a temporary folder and a private port, so real rooms are never touched. It prints no secrets or addresses.
 */

let problems = 0;
const say = (mark: "OK" | "NOTE" | "PROBLEM", part: string, text: string) => {
  if (mark === "PROBLEM") problems++;
  console.log(`  ${mark.padEnd(8)} ${part.padEnd(12)} ${text}`);
};
async function part(name: string, run: () => Promise<string>) {
  try {
    say("OK", name, await run());
  } catch (error) {
    say("PROBLEM", name, (error as Error).message);
  }
}
function must(condition: unknown, otherwise: string): asserts condition {
  if (!condition) throw new Error(otherwise);
}
async function soon(condition: () => boolean, otherwise: string) {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(otherwise);
}

function checkDatabase(folder: string) {
  const [room, member] = [newToken(), newToken()];
  const first = new Store(folder);
  first.addRoom(room, "", "Check", "key", member, Date.now() + 60_000, Date.now());
  first.addMember(member, room, "Test", "hash", Date.now());
  must(first.room(room)?.host_id === member, "a saved record could not be read back");
  first.close();
  const second = new Store(folder);
  try {
    must(second.members(room).length === 1, "records did not survive closing the database");
    second.deleteRoom(room);
    must(second.members(room).length === 0, "deleting a room left its members behind");
  } finally {
    second.close();
  }
  return "saved, read, reopened and deleted test records";
}

/** A person using the real API, as their browser would. */
class Visitor {
  cookie = "";
  view: RoomView | null = null;
  ws: WebSocket | null = null;
  private base: string;
  constructor(base: string) {
    this.base = base;
  }
  async call(method: string, path: string, body?: object | Buffer) {
    const raw = Buffer.isBuffer(body);
    const res = await fetch(this.base + path, {
      method,
      headers: { cookie: this.cookie, ...(body && !raw ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : raw ? new Uint8Array(body) : JSON.stringify(body),
    });
    this.cookie = res.headers.get("set-cookie")?.split(";")[0] ?? this.cookie;
    return res;
  }
  async connect(roomId: string) {
    this.view = null;
    this.ws = new WebSocket(`${this.base.replace("http", "ws")}/api/rooms/${roomId}/ws`, { headers: { cookie: this.cookie, origin: this.base } });
    this.ws.on("error", () => {});
    this.ws.on("message", (data) => {
      const m = JSON.parse(String(data)) as ServerMessage;
      if (m.t === "room") this.view = m.room;
    });
    await soon(() => !!this.view, "a live connection could not be opened");
  }
}

async function checkStorage(host: Visitor, stranger: Visitor, room: string, videoDir: string) {
  const film = randomBytes(CHUNK_BYTES + 300_000); // Two pieces
  film.write("\0\0\0\x18ftypisom", 0, "latin1");
  const started = await host.call("POST", `${room}/video`, { name: "test.mp4", size: film.length, duration: 60, head: film.toString("base64", 0, 64) });
  must(started.status === 201, `the upload could not start (${started.status})`);
  const { videoId } = (await started.json()) as { videoId: string };
  for (let at = 0; at < film.length; at += CHUNK_BYTES) {
    must((await host.call("PUT", `${room}/video/${videoId}?offset=${at}`, film.subarray(at, at + CHUNK_BYTES))).ok, "a piece of the upload failed");
  }
  must((await host.call("POST", `${room}/video/${videoId}/finish`)).ok, "the upload could not finish");
  must(readdirSync(videoDir).length === 1, "the uploaded file is not on the disk");
  const back = Buffer.from(await (await host.call("GET", `${room}/video/${videoId}`)).arrayBuffer());
  const print = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  must(print(back) === print(film), "the video came back different");
  must((await stranger.call("GET", `${room}/video/${videoId}`)).status === 401, "a stranger could open the video");
  return videoId;
}

async function checkRealtime(host: Visitor, guest: Visitor, room: string, roomId: string) {
  await host.connect(roomId);
  must((await guest.call("POST", `${room}/join`, { inviteKey: host.view!.inviteKey, name: "Guest" })).status === 201, "a guest could not join");
  await guest.connect(roomId);
  host.ws!.send(JSON.stringify({ t: "play" }));
  await soon(() => !!guest.view?.playback.playing, "the guest did not get the play message");
  guest.ws!.close();
  await soon(() => host.view!.members.some((m) => !m.online), "the host was not told that the guest left");
  await guest.connect(roomId);
  must(guest.view!.playback.playing, "the guest came back to the wrong state");
  await soon(() => host.view!.members.every((m) => m.online), "the host was not told that the guest came back");
}

async function checkVoice(config: Config) {
  const { answered, ports } = await askStun(config.stunUrls.filter((u) => u.startsWith("stun:")));
  const relays = await relayServers(config).then(
    (list) => list.flatMap((s) => [s.urls].flat().filter((u) => /^turns?:/.test(u)).map((url) => ({ url, user: s.username ?? "", pass: s.credential ?? "" }))),
    (error: Error) => (say("PROBLEM", "Voice relay", error.message), null),
  );
  const advice = relays?.length ? "The result for your relay is below." : "Set up the free relay (INFRASTRUCTURE_SETUP.md, step 4).";
  if (!answered.length) say("NOTE", "Voice", `no helper server answered, so this network probably blocks direct voice. ${advice}`);
  else if (new Set(ports).size > 1) say("NOTE", "Voice", `this network often blocks direct voice. ${advice}`);
  else say("OK", "Voice", ports.length > 1 ? "this network allows direct voice" : "a helper server answered");

  if (!relays) return;
  if (!relays.length) return say("NOTE", "Voice relay", "not set up. Needed only if voice doesn't connect, for example on mobile data");
  const results = await Promise.all(relays.map((r) => askRelay(r.url, r.user, r.pass).then(() => "", (e: Error) => e.message)));
  const working = results.filter((r) => !r).length;
  if (working) say("OK", "Voice relay", `login accepted on ${working} of ${results.length} addresses`);
  else say("PROBLEM", "Voice relay", `no address works: ${[...new Set(results)].join("; ")}`);
}

const tunnelVersion = () => new Promise<boolean>((resolve) => execFile("cloudflared", ["--version"], { windowsHide: true }, (error) => resolve(!error)));

console.log("\n  Checking ROOMPLAY. This takes up to a minute.\n");
try {
  const config = loadConfig();
  const folder = mkdtempSync(join(config.dataDir, "check-"));
  say("OK", "Node.js", `version ${process.versions.node}`);
  const disk = await statfs(config.dataDir);
  const free = (disk.bavail * disk.bsize) / 1024 ** 3;
  say(free > 3 ? "OK" : "NOTE", "Disk", `${free.toFixed(1)} GB free${free > 3 ? "" : ". Make room before uploading a film"}`);
  await part("Database", async () => checkDatabase(folder));

  const passcode = newToken();
  const app = createApp({ ...config, bucket: null, dataDir: folder, host: "127.0.0.1", port: 0, hostPasscode: passcode });
  const videoDir = (app.storage as DiskStorage).dir;
  try {
    await app.listen();
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const [host, guest] = [new Visitor(base), new Visitor(base)];
    const { roomId } = (await (await host.call("POST", "/api/rooms", { passcode, name: "Host", hours: 1 })).json()) as { roomId: string };
    const room = `/api/rooms/${roomId}`;
    await part("Storage", async () => {
      await checkStorage(host, guest, room, videoDir);
      return "uploaded, compared and fetched a test video; a stranger was refused";
    });
    await part("Live link", async () => {
      await checkRealtime(host, guest, room, roomId);
      return "two people connected, shared an event, dropped and came back";
    });
    await part("Clean-up", async () => {
      must((await host.call("DELETE", room)).ok, "the room could not be ended");
      must(readdirSync(videoDir).length === 0, "the video was not deleted");
      return "ending the room deleted the video";
    });
  } finally {
    await app.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  await checkVoice(config);
  if (await tunnelVersion()) say("OK", "Public link", "cloudflared is installed");
  else say("NOTE", "Public link", "cloudflared is not installed. You need it to invite people (INFRASTRUCTURE_SETUP.md, step 2)");
} catch (error) {
  say("PROBLEM", "Setup", (error as Error).message);
}
console.log(problems ? `\n  ${problems} problem${problems > 1 ? "s" : ""} found.\n` : "\n  No problems found. Read any NOTE lines above.\n");
process.exit(problems ? 1 : 0);
