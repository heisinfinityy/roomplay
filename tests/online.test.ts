import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { WebSocket } from "ws";
import { createApp } from "../server/app.ts";
import { signedUrl } from "../server/bucket.ts";
import type { Config } from "../server/config.ts";
import { CHUNK_BYTES, type RoomView, type ServerMessage, type SetupReport } from "../shared/protocol.ts";
import { FakeBucket } from "./fake-bucket.ts";

const SITE = "https://roomplay-test.onrender.com";
const bucket = new FakeBucket();
let clockShift = 0;
let config: Config;
let app: ReturnType<typeof createApp>;
let base = "";
let bucketPort = 0;

// Names like films.localhost don't resolve everywhere, so requests go to the stand-in by number, with the name in a header.
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: string, init: RequestInit = {}) => {
  const url = new URL(input);
  if (!url.hostname.endsWith(".localhost")) return realFetch(input, init);
  const headers = { ...(init.headers as Record<string, string>), "x-test-host": url.host };
  return realFetch(`http://127.0.0.1:${url.port}${url.pathname}${url.search}`, { ...init, headers });
}) as typeof fetch;

async function start() {
  app = createApp(config);
  await app.listen();
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}
before(async () => {
  bucketPort = await bucket.listen();
  config = {
    host: "127.0.0.1", port: 0, dataDir: "/nonexistent", hostPasscode: "test-passcode", maxUploadBytes: 4e9, maxRoomHours: 24, roomsPerAccount: 2, trustProxy: 1,
    addressHeader: "cf-connecting-ip", siteOrigin: SITE, publicUrl: null, stunUrls: [], turn: null, meteredTurn: null, cloudflareTurn: null, now: () => Date.now() + clockShift,
    bucket: { endpoint: `http://localhost:${bucketPort}`, bucket: "films", region: "auto", accessKeyId: bucket.keyId, secretAccessKey: bucket.secret }, bucketLimitBytes: 40e6,
  };
  await start();
});
beforeEach(() => void (bucket.failNext = []));
after(async () => {
  await app.close();
  await bucket.close();
});

let visitors = 0;
class Person {
  jar = new Map<string, string>();
  get cookie() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  username = `person${visitors}`;
  roomId = "";
  view!: RoomView;
  ws!: WebSocket;
  ip = `203.0.113.${visitors++}`;
  call = async (method: string, path: string, body?: unknown) => {
    const res = await realFetch(base + path, {
      method, redirect: "manual",
      headers: { cookie: this.cookie, "cf-connecting-ip": this.ip, "x-forwarded-proto": "https", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) {
      const [name, value] = line.split(";")[0]!.split("=") as [string, string];
      if (value) this.jar.set(name, value);
      else this.jar.delete(name);
    }
    return res;
  };
  room = (method: string, path = "", body?: unknown) => this.call(method, `/api/rooms/${this.roomId}${path}`, body);
  async connect() {
    this.ws = new WebSocket(`${base.replace("http", "ws")}/api/rooms/${this.roomId}/ws`, { headers: { cookie: this.cookie, origin: SITE } });
    this.ws.on("message", (d) => {
      const m = JSON.parse(String(d)) as ServerMessage;
      if (m.t === "room") this.view = m.room;
    });
    this.view = undefined!;
    await until(() => !!this.view);
  }
  async create(hours = 2) {
    if (!this.jar.has("rp_session")) {
      const signed = await this.call("POST", "/api/signup", { code: "test-passcode", username: this.username, name: "Host", password: "popcorn and chips" });
      assert.equal(signed.status, 201);
    }
    const res = await this.call("POST", "/api/rooms", { hours });
    assert.equal(res.status, 201);
    assert.match(res.headers.get("set-cookie")!, /Secure/);
    this.roomId = ((await res.json()) as { roomId: string }).roomId;
    await this.connect();
  }
}
async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail("timed out");
}
const film = (size: number) => {
  const bytes = Buffer.alloc(size, 7);
  bytes.write("\0\0\0\x18ftypisom", 0, "latin1");
  bytes.writeUInt32BE(123456, size - 4);
  return bytes;
};
const json = async <T,>(res: Response) => (await res.json()) as T;
async function begin(p: Person, bytes: Buffer, declared = bytes) {
  const res = await p.room("POST", "/video", { name: "film.mp4", size: bytes.length, duration: 600, head: declared.toString("base64", 0, 64) });
  return { status: res.status, ...(await json<{ videoId: string; direct: boolean; error?: string }>(res)) };
}
async function sendPart(p: Person, videoId: string, bytes: Buffer, offset: number) {
  const { url } = await json<{ url: string }>(await p.room("POST", `/video/${videoId}/part?offset=${offset}`));
  assert.equal((await fetch(url, { method: "PUT", body: new Uint8Array(bytes.subarray(offset, offset + CHUNK_BYTES)) })).status, 200);
}
async function upload(p: Person, bytes: Buffer) {
  const { videoId, direct, status } = await begin(p, bytes);
  assert.deepEqual([status, direct], [201, true]);
  for (let at = 0; at < bytes.length; at += CHUNK_BYTES) await sendPart(p, videoId, bytes, at);
  assert.equal((await p.room("POST", `/video/${videoId}/finish`)).status, 200);
  return videoId;
}

test("signs links exactly as in Amazon's published example", () => {
  const url = signedUrl(
    { endpoint: "https://s3.amazonaws.com", bucket: "examplebucket", region: "us-east-1", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
    "GET", "test.txt", {}, 86400, new Date("2013-05-24T00:00:00Z"),
  );
  assert.equal(new URL(url).searchParams.get("X-Amz-Signature"), "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
});

test("a film goes straight to the bucket and plays from it, for members only", async () => {
  const host = new Person();
  await host.create();
  const bytes = film(CHUNK_BYTES * 2 + 1000);
  const videoId = await upload(host, bytes);
  await until(() => host.view.video?.ready === true);
  const res = await host.room("GET", `/video/${videoId}`);
  assert.equal(res.status, 302);
  const link = res.headers.get("location")!;
  assert.ok(!link.includes(bucket.secret));
  const part = await fetch(link, { headers: { Range: `bytes=${CHUNK_BYTES - 5}-${CHUNK_BYTES + 4}` } });
  assert.deepEqual([part.status, part.headers.get("content-type")], [206, "video/mp4"]);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(CHUNK_BYTES - 5, CHUNK_BYTES + 5));
  assert.equal((await fetch(link.replace(/.$/, (c) => (c === "0" ? "1" : "0")))).status, 403, "a changed link is refused");
  assert.equal((await new Person().call("GET", `/api/rooms/${host.roomId}/video/${videoId}`)).status, 401);
  assert.equal((await host.room("DELETE")).status, 200);
  assert.equal((await fetch(link)).status, 404, "the link is dead once the room ends");
});

test("a missing piece is noticed, and the upload carries on from there", async () => {
  const host = new Person();
  await host.create();
  const bytes = film(CHUNK_BYTES * 2 + 1000);
  const { videoId } = await begin(host, bytes);
  await sendPart(host, videoId, bytes, 0);
  await sendPart(host, videoId, bytes, CHUNK_BYTES * 2);
  const early = await host.room("POST", `/video/${videoId}/finish`);
  assert.deepEqual([early.status, (await json<{ received: number }>(early)).received], [409, CHUNK_BYTES]);
  await sendPart(host, videoId, bytes, CHUNK_BYTES);
  assert.equal((await host.room("POST", `/video/${videoId}/finish`)).status, 200);
  await host.room("DELETE");
});

test("finishing survives an answer that got lost", async () => {
  const host = new Person();
  await host.create();
  const bytes = film(5000);
  const { videoId } = await begin(host, bytes);
  await sendPart(host, videoId, bytes, 0);
  const id = [...bucket.uploads.keys()][0]!;
  bucket.objects.set(`videos/${videoId}`, { body: bytes, type: "video/mp4" }); // Joined, but the server never heard back
  bucket.uploads.delete(id);
  assert.equal((await host.room("POST", `/video/${videoId}/finish`)).status, 200);
  await host.room("DELETE");
});

test("a page disguised as a film is refused and deleted", async () => {
  const host = new Person();
  await host.create();
  const page = Buffer.from("<html><script>alert(1)</script></html>".padEnd(200));
  assert.equal((await begin(host, page)).status, 415);
  const { videoId } = await begin(host, page, film(64));
  await sendPart(host, videoId, page, 0);
  assert.equal((await host.room("POST", `/video/${videoId}/finish`)).status, 415);
  assert.ok(!bucket.objects.has(`videos/${videoId}`));
  await host.room("DELETE");
});

test("films can never add up to more than the free allowance", async () => {
  const [a, b] = [new Person(), new Person()];
  await a.create();
  await b.create();
  assert.equal((await begin(a, film(30e6))).status, 201);
  const refused = await begin(b, film(15e6));
  assert.equal(refused.status, 507);
  assert.match(refused.error!, /0\.0 GB left/);
  assert.equal((await begin(b, film(9e6))).status, 201, "a smaller film still fits");
  await a.room("DELETE");
  await b.room("DELETE");
  assert.equal(bucket.uploads.size, 0, "unfinished uploads are cancelled");
});

test("after a restart everyone comes back to the same room, paused where the film was", async () => {
  const [host, guest] = [new Person(), new Person()];
  await host.create();
  const videoId = await upload(host, film(5000));
  await realFetch(`${base}/api/rooms/${host.roomId}/subtitles`, { method: "POST", headers: { cookie: host.cookie, "content-type": "text/plain" }, body: "1\n00:00:01,000 --> 00:00:02,000\nhello" });
  guest.roomId = host.roomId;
  assert.equal((await guest.room("POST", "/join", { inviteKey: host.view.inviteKey, name: "Guest" })).status, 201);
  host.ws.send(JSON.stringify({ t: "delegate", memberId: host.view.members[1]!.id }));
  host.ws.send(JSON.stringify({ t: "seek", position: 100 }));
  host.ws.send(JSON.stringify({ t: "play" }));
  host.ws.send(JSON.stringify({ t: "chat", text: "back in a minute" }));
  await until(() => host.view.playback.playing);
  await until(() => app.store.chat(host.roomId).length === 1);
  clockShift += 60_000;
  await app.close();
  clockShift += 20 * 60_000; // Asleep for twenty minutes
  await start();
  await host.connect();
  await guest.connect();
  assert.equal((await host.call("GET", "/api/me")).status, 200, "still signed in");
  assert.equal(host.view.title, "Host’s room");
  assert.equal(host.view.playback.playing, false);
  assert.ok(Math.abs(host.view.playback.position - 160) < 1.5, `position ${host.view.playback.position}`);
  assert.equal(host.view.delegateId, guest.view.you);
  assert.match(await (await guest.room("GET", `/subtitles/${guest.view.video!.subtitles!.id}`)).text(), /hello/);
  assert.deepEqual(app.store.chat(host.roomId).map((m) => m.text), ["back in a minute"]);
  assert.equal((await guest.room("GET", `/video/${videoId}`)).status, 302);
  await host.room("DELETE");
  assert.ok(![...bucket.objects.keys()].some((k) => k.endsWith(".vtt")), "subtitles are deleted with the room");
});

test("a film whose room expired during sleep is deleted at the next start, with anything left over", async () => {
  const host = new Person();
  await host.create(1);
  const videoId = await upload(host, film(5000));
  await app.close();
  clockShift += 2 * 3_600_000;
  for (const key of ["videos/lost-1", "videos/lost-2", "videos/lost-3", "check/old"]) bucket.objects.set(key, { body: Buffer.alloc(1), type: "" });
  bucket.uploads.set("forgotten", { key: "videos/x", type: "", parts: new Map() });
  await start();
  assert.ok(!bucket.objects.has(`videos/${videoId}`));
  assert.deepEqual([...bucket.objects.keys()], ["state/rooms.json"]);
  assert.equal(bucket.uploads.size, 0);
});

test("bucket rules: only this site may send films, and storage deletes forgotten ones itself", () => {
  assert.deepEqual(bucket.origins, [SITE]);
  assert.match(bucket.lifecycle, /<Prefix>videos\/<\/Prefix>.*<Status>Enabled<\/Status>.*<Days>2<\/Days>/);
});

test("an idle server doesn't use up the free requests", async () => {
  const { writes, reads } = bucket;
  for (let i = 0; i < 50; i++) await app.sweep();
  assert.deepEqual([bucket.writes, bucket.reads], [writes, reads]);
});

test("storage trouble gives a clear message, and short trouble is ridden out", async () => {
  const host = new Person();
  await host.create();
  bucket.failNext = [503, 500];
  assert.equal((await begin(host, film(5000))).status, 201, "two hiccups are retried");
  bucket.failNext = [403, 403];
  const res = await begin(host, film(5000));
  assert.equal(res.status, 502);
  assert.match(res.error!, /film storage isn't working/);
  await host.room("DELETE");
});

test("if saved rooms can't be read, it refuses to start and deletes nothing", async () => {
  const host = new Person();
  await host.create();
  const videoId = await upload(host, film(5000));
  await app.close();
  bucket.failNext = [500, 500, 500];
  const broken = createApp(config);
  await assert.rejects(broken.listen());
  await broken.close();
  assert.ok(bucket.objects.has(`videos/${videoId}`));
  bucket.failNext = [];
  await start();
  await host.connect();
  await host.room("DELETE");
});

test("the setup check needs the passcode and explains a wrong key", async () => {
  const p = new Person();
  assert.equal((await p.call("POST", "/api/setup", { passcode: "wrong" })).status, 401);
  const good = await json<SetupReport>(await p.call("POST", "/api/setup", { passcode: "test-passcode" }));
  assert.deepEqual([good.storage.ok, good.storage.online], [true, true]);
  assert.equal((await fetch(good.links!.put, { method: "PUT", body: "hello" })).status, 200);
  assert.equal(await (await fetch(good.links!.get)).text(), "hello");
  assert.equal((await fetch(good.links!.remove, { method: "DELETE" })).status, 204);
  assert.ok(!JSON.stringify(good).includes(bucket.secret));

  const { bucket: right } = config;
  await app.close();
  for (const [change, reason] of [[{ secretAccessKey: "wrong" }, /answer 403 SignatureDoesNotMatch/], [{ bucket: "other" }, /NoSuchBucket/]] as const) {
    config.bucket = { ...right!, ...change };
    const broken = createApp(config);
    await assert.rejects(broken.listen(), reason);
    await broken.close();
  }
  config.bucket = right;
  await start();
});

test("the page may load films only from this bucket", async () => {
  const policy = (await realFetch(`${base}/api/health`)).headers.get("content-security-policy")!;
  assert.match(policy, new RegExp(`media-src 'self' blob: http://films\\.localhost:${bucketPort};`));
  assert.match(policy, /connect-src 'self' wss:\/\/roomplay-test\.onrender\.com http:\/\/films\.localhost/);
});
