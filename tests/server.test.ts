import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { WebSocket } from "ws";
import { createApp } from "../server/app.ts";
import type { Config } from "../server/config.ts";
import { parseIceUrl } from "../server/stun.ts";
import { toVtt } from "../server/subtitles.ts";
import { positionAt, type ChatMessage, type RoomView, type ServerMessage } from "../shared/protocol.ts";

const PASSCODE = "test-passcode";
const dataDir = mkdtempSync(join(tmpdir(), "roomplay-"));
let clockShift = 0;
const config: Config = {
  host: "127.0.0.1", port: 0, dataDir, bucket: null, bucketLimitBytes: 0, siteOrigin: null, addressHeader: null, hostPasscode: PASSCODE, maxUploadBytes: 20 * 1024 * 1024, maxRoomHours: 24,
  trustProxy: "loopback", stunUrls: ["stun:example.test"], turn: null, meteredTurn: null, cloudflareTurn: null, publicUrl: null, now: () => Date.now() + clockShift,
};
let app: ReturnType<typeof createApp>;
let base = "";
const videoDir = join(dataDir, "videos");

async function start() {
  app = createApp(config);
  await app.listen();
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}
before(start);
after(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

let visitor = 0;
/** One person's browser: keeps cookies, and has its own address so rate limits don't mix between tests. */
class Person {
  cookie = "";
  ip = `10.0.${visitor >> 8}.${visitor++ & 255}`;
  view!: RoomView;
  roomId = "";
  ws!: WebSocket;
  closed = 0;
  errors: string[] = [];
  signals: ServerMessage[] = [];
  chat: ChatMessage[] = [];

  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const raw = body instanceof Uint8Array;
    const res = await fetch(base + path, {
      method,
      headers: { cookie: this.cookie, "x-forwarded-for": this.ip, ...(body && !raw ? { "content-type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : raw ? Buffer.from(body as Uint8Array) : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0]!;
    return res;
  }
  room = (method: string, path = "", body?: unknown, headers?: Record<string, string>) => this.call(method, `/api/rooms/${this.roomId}${path}`, body, headers);

  async create(hours = 1) {
    const res = await this.call("POST", "/api/rooms", { passcode: PASSCODE, name: "Host", hours });
    assert.equal(res.status, 201);
    this.roomId = ((await res.json()) as { roomId: string }).roomId;
    await this.connect();
    return res;
  }
  async join(host: Person, name = "Guest") {
    this.roomId = host.roomId;
    return this.room("POST", "/join", { inviteKey: host.view.inviteKey, name });
  }
  async connect() {
    this.ws = new WebSocket(`${base.replace("http", "ws")}/api/rooms/${this.roomId}/ws`, { headers: { cookie: this.cookie, origin: base } });
    this.ws.on("close", (code) => (this.closed = code));
    this.ws.on("message", (data) => {
      const m = JSON.parse(String(data)) as ServerMessage;
      if (m.t === "room") this.view = m.room;
      if (m.t === "error") this.errors.push(m.message);
      if (m.t === "signal") this.signals.push(m);
      if (m.t === "chat") this.chat.push(...m.messages);
    });
    await until(() => !!this.view);
  }
  send = (message: unknown) => this.ws.send(JSON.stringify(message));
  me = () => this.view.members.find((m) => m.id === this.view.you)!;
}

async function until(check: () => boolean, what = "condition") {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`Timed out waiting for: ${what}`);
}
const settle = () => new Promise((r) => setTimeout(r, 80));
const guestOf = async (host: Person, name?: string) => {
  const guest = new Person();
  assert.equal((await guest.join(host, name)).status, 201);
  await guest.connect();
  return guest;
};
/** Bytes that start like a real MP4 file. */
const fakeMp4 = (size: number) => {
  const bytes = new Uint8Array(size).map((_, i) => i % 251);
  bytes.set(Buffer.from("\0\0\0\x18ftypisom"), 0);
  return bytes;
};
const head = Buffer.from(fakeMp4(64)).toString("base64");
async function upload(p: Person, bytes = fakeMp4(5000)) {
  const started = await p.room("POST", "/video", { name: "film.mp4", size: bytes.length, duration: 100, head });
  assert.equal(started.status, 201);
  const { videoId } = (await started.json()) as { videoId: string };
  assert.equal((await p.room("PUT", `/video/${videoId}?offset=0`, bytes)).status, 200);
  return { videoId, finished: await p.room("POST", `/video/${videoId}/finish`) };
}

describe("getting in", () => {
  test("health check answers", async () => {
    const res = await fetch(`${base}/api/health`);
    assert.deepEqual([res.status, await res.json()], [200, { ok: true, database: true, storage: true }]);
  });

  test("opening a room needs the passcode, and guesses are limited", async () => {
    const p = new Person();
    for (let i = 0; i < 10; i++) assert.equal((await p.call("POST", "/api/rooms", { passcode: "nope", name: "X", hours: 1 })).status, 401);
    assert.equal((await p.call("POST", "/api/rooms", { passcode: PASSCODE, name: "X", hours: 1 })).status, 429);
  });

  test("the host's credential is only ever in an HttpOnly cookie", async () => {
    const host = new Person();
    const res = await host.create();
    const cookie = res.headers.get("set-cookie")!;
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    const secret = host.cookie.split(".")[1]!;
    const guest = await guestOf(host);
    for (const view of [host.view, guest.view]) assert.ok(!JSON.stringify(view).includes(secret));
    assert.equal(guest.view.inviteKey, undefined, "guests are not sent the invite key");
  });

  test("the cookie is marked Secure behind an HTTPS tunnel", async () => {
    const p = new Person();
    const res = await p.call("POST", "/api/rooms", { passcode: PASSCODE, name: "X", hours: 1 }, { "x-forwarded-proto": "https" });
    assert.match(res.headers.get("set-cookie")!, /Secure/);
  });

  test("a wrong invite key is refused", async () => {
    const host = new Person();
    await host.create();
    const p = new Person();
    p.roomId = host.roomId;
    assert.equal((await p.room("POST", "/join", { inviteKey: "wrong", name: "X" })).status, 403);
    assert.equal((await p.room("GET", "/me")).status, 401);
  });

  test("25 people joining at once fill exactly 10 seats", async () => {
    const host = new Person();
    await host.create();
    const results = await Promise.all(Array.from({ length: 25 }, () => new Person().join(host)));
    assert.equal(results.filter((r) => r.status === 201).length, 9);
    assert.equal(results.filter((r) => r.status === 409).length, 16);
    await until(() => host.view.members.length === 10);
    clockShift += 6 * 60_000;
    assert.equal((await new Person().join(host)).status, 201, "someone gone for over five minutes gives up their seat");
    await until(() => host.view.members.length === 10);
  });

  test("a cookie from one room does nothing in another", async () => {
    const [a, b] = [new Person(), new Person()];
    await a.create();
    await b.create();
    const stolen = a.cookie.split("=")[1];
    const res = await a.call("GET", `/api/rooms/${b.roomId}/me`, undefined, { cookie: `rp_${b.roomId}=${stolen}` });
    assert.equal(res.status, 401);
  });

  test("other websites can't connect or act", async () => {
    const host = new Person();
    await host.create();
    const ws = new WebSocket(`${base.replace("http", "ws")}/api/rooms/${host.roomId}/ws`, { headers: { cookie: host.cookie, origin: "https://evil.test" } });
    const status = await new Promise((r) => { ws.on("unexpected-response", (_q, res) => r(res.statusCode)); ws.on("open", () => r("open")); ws.on("error", () => {}); });
    assert.equal(status, 403);
    assert.equal((await host.room("DELETE", "", undefined, { origin: "https://evil.test" })).status, 403);
  });
});

describe("who may do what", () => {
  test("a guest can't control, appoint, remove, upload or end", async () => {
    const host = new Person();
    await host.create();
    const { finished } = await upload(host);
    assert.equal(finished.status, 200);
    const guest = await guestOf(host);
    guest.send({ t: "play" });
    guest.send({ t: "seek", position: 50 });
    guest.send({ t: "delegate", memberId: guest.view.you });
    guest.send({ t: "remove", memberId: host.view.you });
    await until(() => guest.errors.length === 4, "four refusals");
    assert.equal((await guest.room("POST", "/video", { name: "a", size: 10, duration: 1 })).status, 403);
    assert.equal((await guest.room("DELETE", "/video")).status, 403);
    assert.equal((await guest.room("DELETE")).status, 403);
    assert.deepEqual([host.view.playback.playing, host.view.playback.position, host.view.delegateId], [false, 0, null]);
  });

  test("a delegate can control playback, but not hand it on, remove people or end the room", async () => {
    const host = new Person();
    await host.create();
    await upload(host);
    const guest = await guestOf(host);
    host.send({ t: "delegate", memberId: guest.view.you });
    await until(() => guest.view.delegateId === guest.view.you);
    guest.send({ t: "play" });
    await until(() => host.view.playback.playing);
    guest.send({ t: "delegate", memberId: null });
    guest.send({ t: "remove", memberId: host.view.you });
    await until(() => guest.errors.length === 2);
    assert.equal((await guest.room("DELETE")).status, 403);
    host.send({ t: "delegate", memberId: null });
    await until(() => guest.view.delegateId === null);
    guest.send({ t: "pause" });
    await until(() => guest.errors.length === 3, "control taken back at once");
    assert.equal(host.view.playback.playing, true);
  });

  test("removing someone cuts them off and changes the invite link", async () => {
    const host = new Person();
    await host.create();
    const { videoId } = await upload(host);
    const guest = await guestOf(host);
    const oldKey = host.view.inviteKey;
    assert.equal((await guest.room("GET", `/video/${videoId}`)).status, 200);
    host.send({ t: "remove", memberId: guest.view.you });
    await until(() => guest.closed === 4003);
    assert.equal((await guest.room("GET", `/video/${videoId}`)).status, 401);
    await until(() => host.view.inviteKey !== oldKey);
    const again = new Person();
    again.roomId = host.roomId;
    assert.equal((await again.room("POST", "/join", { inviteKey: oldKey, name: "Back" })).status, 403);
  });

  test("voice set-up data reaches only the person it is for, in the same room", async () => {
    const [host, other] = [new Person(), new Person()];
    await host.create();
    await other.create();
    const [a, b] = [await guestOf(host, "A"), await guestOf(host, "B")];
    host.send({ t: "signal", to: a.view.you, signal: { restart: true } });
    other.send({ t: "signal", to: a.view.you, signal: { restart: true } });
    await until(() => a.signals.length === 1);
    await settle();
    assert.deepEqual(a.signals, [{ t: "signal", from: host.view.you, signal: { restart: true } }]);
    assert.equal(b.signals.length, 0);
  });

  test("broken messages are ignored", async () => {
    const host = new Person();
    await host.create();
    for (const bad of ["{", "null", "[]", "5", '{"t":"seek","position":"x"}', '{"t":"signal","to":5}', '{"t":"nope"}']) host.ws.send(bad);
    host.send({ t: "status", inVoice: true, muted: false, buffering: false });
    await until(() => host.me().inVoice);
  });
});

describe("chat", () => {
  const texts = (p: Person) => p.chat.map((m) => m.text);
  test("reaches everyone in the room and nobody else, and newcomers see what was said", async () => {
    const [host, other] = [new Person(), new Person()];
    await host.create();
    await other.create();
    const guest = await guestOf(host, "Tẹ́mi");
    guest.send({ t: "chat", text: "  Ẹ kú alẹ́ 👩🏾‍⚕️ <b>hi</b>  " });
    await until(() => host.chat.length === 1 && guest.chat.length === 1);
    assert.deepEqual([host.chat[0]!.text, host.chat[0]!.name, host.chat[0]!.memberId], ["Ẹ kú alẹ́ 👩🏾‍⚕️ <b>hi</b>".normalize("NFC"), "Tẹ́mi".normalize("NFC"), guest.view.you]);
    assert.equal((await guest.room("POST", "/leave")).status, 200);
    const late = await guestOf(host, "Late");
    await until(() => late.chat.length === 1);
    assert.equal(late.chat[0]!.name, "Tẹ́mi".normalize("NFC"), "the name stays after they left");
    await settle();
    assert.equal(other.chat.length, 0);
    await host.room("DELETE");
    assert.equal(app.store.chat(host.roomId).length, 0, "messages go with the room");
  });

  test("empty, overlong and disguised messages, and floods, are held back", async () => {
    const host = new Person();
    await host.create();
    for (const text of ["", "   ", "x".repeat(501), 5, null]) host.send({ t: "chat", text });
    host.send({ t: "chat", text: "a\u202eb\nc" });
    for (let i = 0; i < 12; i++) host.send({ t: "chat", text: `n${i}` });
    await until(() => host.errors.length === 3);
    assert.deepEqual(texts(host), ["a b c", ...Array.from({ length: 9 }, (_, i) => `n${i}`)]);
  });

  test("a room remembers its last 200 messages", async () => {
    const host = new Person();
    await host.create();
    for (let i = 0; i < 230; i++) app.store.addChat(host.roomId, host.view.you, "Host", `m${i}`, i);
    const guest = await guestOf(host);
    await until(() => guest.chat.length > 0);
    assert.deepEqual([guest.chat.length, guest.chat[0]!.text, guest.chat.at(-1)!.text], [200, "m30", "m229"]);
  });
});

describe("video", () => {
  test("uploads in ordered pieces, then plays by range for members only", async () => {
    const host = new Person();
    await host.create();
    const bytes = fakeMp4(9 * 1024 * 1024);
    const split = 8 * 1024 * 1024;
    const { videoId } = (await (await host.room("POST", "/video", { name: "film.mp4", size: bytes.length, duration: 100, head })).json()) as { videoId: string };
    assert.equal((await host.room("PUT", `/video/${videoId}?offset=0`, bytes.slice(0, split))).status, 200);
    const wrong = await host.room("PUT", `/video/${videoId}?offset=5`, bytes.slice(split));
    assert.deepEqual([wrong.status, ((await wrong.json()) as { received: number }).received], [409, split]);
    assert.equal((await host.room("POST", `/video/${videoId}/finish`)).status, 409, "can't finish early");
    assert.equal((await host.room("GET", `/video/${videoId}`)).status, 404, "can't watch early");
    assert.equal((await host.room("PUT", `/video/${videoId}?offset=${split}`, bytes.slice(split))).status, 200);
    assert.equal((await host.room("POST", `/video/${videoId}/finish`)).status, 200);

    const part = await host.room("GET", `/video/${videoId}`, undefined, { range: "bytes=8388600-8388619" });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-type"), "video/mp4");
    assert.deepEqual(new Uint8Array(await part.arrayBuffer()), bytes.slice(8388600, 8388620));
    assert.equal((await fetch(`${base}/api/rooms/${host.roomId}/video/${videoId}`)).status, 401);
  });

  test("refuses files that are too big, oversized pieces and files that aren't video", async () => {
    const host = new Person();
    await host.create();
    assert.equal((await host.room("POST", "/video", { name: "a", size: 10, duration: 1, head: "PGh0bWw+" })).status, 415, "refused before uploading");
    assert.equal((await host.room("POST", "/video", { name: "a", size: config.maxUploadBytes + 1, duration: 1, head })).status, 413);
    const { videoId } = (await (await host.room("POST", "/video", { name: "a", size: 10, duration: 1, head })).json()) as { videoId: string };
    const tooMuch = await host.room("PUT", `/video/${videoId}?offset=0`, new Uint8Array(11));
    assert.equal(tooMuch.status, 413);
    const { finished } = await upload(host, new TextEncoder().encode("<html><script>alert(1)</script></html>"));
    assert.equal(finished.status, 415);
    await until(() => host.view.video === null);
  });

  test("a new video replaces the old file", async () => {
    const host = new Person();
    await host.create();
    const first = await upload(host);
    const second = await upload(host);
    const files = readdirSync(videoDir);
    assert.ok(!files.includes(`${first.videoId}.video`));
    assert.ok(files.includes(`${second.videoId}.video`));
  });
});

describe("playback", () => {
  test("play, seek and pause give everyone the same position", async () => {
    const host = new Person();
    await host.create();
    await upload(host);
    const guest = await guestOf(host);
    host.send({ t: "play" });
    await until(() => guest.view.playback.playing);
    host.send({ t: "seek", position: 40 });
    await until(() => guest.view.playback.position === 40);
    clockShift += 10_000;
    host.send({ t: "pause" });
    await until(() => !guest.view.playback.playing);
    assert.deepEqual(guest.view.playback, host.view.playback);
    assert.ok(Math.abs(guest.view.playback.position - 49.7) < 0.4, `position ${guest.view.playback.position}`);
    host.send({ t: "seek", position: 1e9 });
    await until(() => guest.view.playback.position === 100, "seeks stop at the end");
    host.send({ t: "play" });
    await until(() => guest.view.playback.playing && guest.view.playback.position === 0, "play at the end starts again");
  });

  test("quick skips add up, and stop at both ends", async () => {
    const host = new Person();
    await host.create();
    await upload(host);
    const guest = await guestOf(host);
    host.send({ t: "seek", position: 30 });
    for (let i = 0; i < 3; i++) host.send({ t: "skip", seconds: 10 });
    await until(() => host.view.playback.position === 60);
    host.send({ t: "skip", seconds: -10 });
    await until(() => guest.view.playback.position === 50);
    host.send({ t: "skip", seconds: -500 });
    await until(() => guest.view.playback.position === 0);
    guest.send({ t: "skip", seconds: 10 });
    await until(() => guest.errors.length === 1);
    assert.equal(host.view.playback.position, 0);
  });

  test("position arithmetic", () => {
    assert.equal(positionAt({ playing: true, position: 5, at: 1000 }, 500, 60), 5);
    assert.equal(positionAt({ playing: true, position: 5, at: 1000 }, 3000, 60), 7);
    assert.equal(positionAt({ playing: false, position: 5, at: 1000 }, 9000, 60), 5);
    assert.equal(positionAt({ playing: true, position: 5, at: 0 }, 1e9, 60), 60);
  });
});

describe("subtitles", () => {
  const SRT = "\uFEFF1\r\n00:00:01,000 --> 00:00:04,500\r\n<i>Ẹ kú alẹ́</i> & <font color=red>welcome</font>\r\n{\\an8}line two\r\n\r\n2\r\n00:01:02,5 --> 00:01:03,000\r\n<script>x</script> 1 < 2\r\n3\r\n01:00:00,000 --> 01:00:01,000\r\nlast";
  const send = (p: Person, text: string) => fetch(`${base}/api/rooms/${p.roomId}/subtitles?name=film.srt`, { method: "POST", headers: { cookie: p.cookie, "content-type": "text/plain;charset=utf-8" }, body: text });

  test("SRT becomes clean WebVTT", () => {
    assert.equal(toVtt(SRT), "WEBVTT\n\n00:00:01.000 --> 00:00:04.500\n<i>Ẹ kú alẹ́</i> &amp; welcome\nline two\n\n00:01:02.500 --> 00:01:03.000\nx 1 &lt; 2\n\n01:00:00.000 --> 01:00:01.000\nlast\n");
    assert.equal(toVtt("WEBVTT\n\nintro\n00:01.000 --> 00:02.000 align:start\nhi\n"), "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n");
    for (const bad of ["", "hello", "PK\u0003\u0004", "00:00:05,000 --> 00:00:01,000\nbackwards"]) assert.equal(toVtt(bad), null);
  });

  test("added by the host, seen by members only, and gone with the film", async () => {
    const host = new Person();
    await host.create();
    assert.equal((await send(host, SRT)).status, 409, "needs a video first");
    await upload(host);
    const guest = await guestOf(host);
    assert.equal((await send(guest, SRT)).status, 403);
    assert.equal((await send(host, "not subtitles")).status, 415);
    assert.equal((await send(host, SRT)).status, 201);
    await until(() => !!guest.view.video?.subtitles);
    const { id, name } = guest.view.video!.subtitles!;
    assert.equal(name, "film.srt");
    const res = await guest.room("GET", `/subtitles/${id}`);
    assert.match(res.headers.get("content-type")!, /^text\/vtt/);
    assert.match(await res.text(), /Ẹ kú alẹ́/);
    assert.equal((await fetch(`${base}/api/rooms/${host.roomId}/subtitles/${id}`)).status, 401);
    await app.sweep();
    assert.ok(readdirSync(videoDir).includes(`${id}.vtt`), "clean-up leaves subtitles in use alone");
    assert.equal((await send(host, SRT)).status, 201);
    assert.ok(!readdirSync(videoDir).includes(`${id}.vtt`), "replaced files are deleted");
    await until(() => guest.view.video!.subtitles!.id !== id);
    const second = guest.view.video!.subtitles!.id;
    await upload(host);
    await until(() => guest.view.video?.subtitles === null);
    assert.ok(!readdirSync(videoDir).includes(`${second}.vtt`));
  });
});

describe("voice servers", () => {
  const realFetch = globalThis.fetch;
  const metered = { domain: "app.metered.live", apiKey: "secret-key" };
  test("members get the relay login, never the key; without the service they still get the direct servers", async () => {
    const host = new Person();
    await host.create();
    Object.assign(config, { meteredTurn: metered });
    let answer = () => Response.json([{ urls: "turn:relay.test:80", username: "u", credential: "p" }]);
    globalThis.fetch = (async (url: string, init?: RequestInit) => (String(url).startsWith("https://app.metered.live/") ? answer() : realFetch(url, init))) as typeof fetch;
    try {
      const body = await (await host.room("GET", "/ice")).text();
      assert.deepEqual(JSON.parse(body).iceServers, [{ urls: ["stun:example.test"] }, { urls: "turn:relay.test:80", username: "u", credential: "p" }]);
      assert.ok(!body.includes("secret-key"));
      assert.equal((await fetch(`${base}/api/rooms/${host.roomId}/ice`)).status, 401);
      answer = () => new Response("", { status: 401 });
      assert.deepEqual(((await (await host.room("GET", "/ice")).json()) as { iceServers: unknown[] }).iceServers, [{ urls: ["stun:example.test"] }]);
    } finally {
      globalThis.fetch = realFetch;
      config.meteredTurn = null;
    }
  });

  test("the public address goes to the host only", async () => {
    config.publicUrl = "https://some-name.trycloudflare.com";
    const host = new Person();
    await host.create();
    const guest = await guestOf(host);
    config.publicUrl = null;
    assert.deepEqual([host.view.publicUrl, guest.view.publicUrl], ["https://some-name.trycloudflare.com", undefined]);
  });

  test("voice server addresses", () => {
    assert.deepEqual(parseIceUrl("turn:a.b:80?transport=tcp"), { relay: true, tls: false, host: "a.b", port: 80, tcp: true });
    assert.deepEqual(parseIceUrl("turns:a.b:443?transport=tcp"), { relay: true, tls: true, host: "a.b", port: 443, tcp: true });
    assert.equal(parseIceUrl("stun:a.b").port, 3478);
    assert.throws(() => parseIceUrl("https://a.b"));
  });
});

describe("ending", () => {
  test("rooms survive a restart", async () => {
    const host = new Person();
    await host.create();
    const { videoId } = await upload(host);
    await app.close();
    await start();
    await host.connect();
    assert.equal(host.view.video?.ready, true);
    assert.equal((await host.room("GET", `/video/${videoId}`)).status, 200);
  });

  test("an expired room is closed and its video deleted", async () => {
    const host = new Person();
    await host.create(1);
    const { videoId } = await upload(host);
    clockShift += 61 * 60_000;
    assert.equal((await host.room("GET", `/video/${videoId}`)).status, 404, "closed even before clean-up runs");
    await app.sweep();
    await until(() => host.closed === 4004);
    assert.ok(!readdirSync(videoDir).includes(`${videoId}.video`));
  });

  test("the host can end the room at once", async () => {
    const host = new Person();
    await host.create();
    const { videoId } = await upload(host);
    const guest = await guestOf(host);
    assert.equal((await host.room("DELETE")).status, 200);
    await until(() => guest.closed === 4004);
    assert.equal((await guest.room("GET", "/me")).status, 404);
    assert.ok(!readdirSync(videoDir).includes(`${videoId}.video`));
  });
});
