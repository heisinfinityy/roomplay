import { existsSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import { WebSocketServer, type WebSocket } from "ws";
import { MAX_TITLE_LENGTH, type ClientMessage, type Me, type Signal } from "../shared/protocol.ts";
import { Accounts, SESSION_COOKIE, SESSION_DAYS, viewOf } from "./accounts.ts";
import { Backup } from "./backup.ts";
import { BucketError } from "./bucket.ts";
import type { Config } from "./config.ts";
import { iceServers } from "./ice.ts";
import { Problem } from "./problem.ts";
import { Rooms } from "./rooms.ts";
import { cleanChat, cleanName, cookieName, RateLimiter, readCookie, sameOrigin, sameSecret } from "./security.ts";
import type { AccountRow } from "./store.ts";
import { setupReport } from "./setup.ts";
import { BucketStorage, DiskStorage } from "./storage.ts";
import { Store } from "./store.ts";
import { toVtt } from "./subtitles.ts";
import { Uploads } from "./uploads.ts";

const SWEEP_MS = 30_000;
const HEARTBEAT_MS = 25_000;
const SOCKET_PATH = /^\/api\/rooms\/([\w-]{1,40})\/ws$/;

/** The built web app: dist/web, whether running from source or from dist/server. */
function webDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, "../web"), join(here, "../dist/web")].find((dir) => existsSync(join(dir, "assets"))) ?? join(here, "../dist/web");
}

export function createApp(config: Config) {
  const store = new Store(config.bucket ? null : config.dataDir);
  const storage = config.bucket ? new BucketStorage(config.bucket, config.bucketLimitBytes) : new DiskStorage(config.dataDir);
  const backup = storage instanceof BucketStorage ? new Backup(store, storage.bucket, config.now) : null;
  const rooms = new Rooms(store, storage, config);
  const uploads = new Uploads(rooms, config);
  const accounts = new Accounts(store, config);
  const passcodeTries = new RateLimiter(10, 10 * 60_000);
  const chatPace = new RateLimiter(10, 10_000);
  const joinTries = new RateLimiter(30, 10 * 60_000);
  const signInTries = new RateLimiter(20, 10 * 60_000);
  const nameTries = new RateLimiter(10, 10 * 60_000);
  const signUpTries = new RateLimiter(10, 10 * 60_000);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);

  const films = storage instanceof BucketStorage ? storage.bucket.origin : "";
  const socket = config.siteOrigin?.replace("https:", "wss:") ?? "";
  app.use((req, res, next) => {
    res.set({
      "Content-Security-Policy":
        `default-src 'self'; media-src 'self' blob: ${films}; connect-src 'self' ${socket} ${films}; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
      "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
    });
    // Another website must not be able to act through a visitor's cookies.
    if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req, false, config.siteOrigin)) throw new Problem(403, "Request from another site refused.");
    next();
  });

  // ---- API ----

  const api = express.Router();
  api.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  api.use(express.json({ limit: "10kb" }));

  const setCookie = (req: Request, res: Response, roomId: string, value: string) =>
    res.cookie(cookieName(roomId), value, {
      httpOnly: true,
      sameSite: "strict",
      secure: req.secure,
      path: `/api/rooms/${roomId}`,
      maxAge: Math.max(0, rooms.room(roomId).expires_at - config.now()),
    });

  /** The room, and the member whose cookie came with this request. */
  const who = (req: Request) => {
    const roomId = String(req.params.roomId);
    const member = rooms.authenticate(roomId, readCookie(req, cookieName(roomId)));
    return { room: rooms.room(roomId), member };
  };

  // ---- Accounts ----

  const setSession = (req: Request, res: Response, token: string) =>
    res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: "strict", secure: req.secure, path: "/", maxAge: SESSION_DAYS * 86_400_000 });
  const clearSession = (res: Response) => res.clearCookie(SESSION_COOKIE, { path: "/" });
  /** The signed-in account, if any. A session that was renewed gets a fresh cookie. */
  const accountOf = (req: Request, res: Response): AccountRow | null => {
    const token = readCookie(req, SESSION_COOKIE);
    const found = accounts.fromSession(token);
    if (found?.renewed) setSession(req, res, token!);
    return found?.account ?? null;
  };
  const requireAccount = (req: Request, res: Response) => {
    const account = accountOf(req, res);
    if (!account) throw new Problem(401, "Sign in first.");
    return account;
  };
  const me = (account: AccountRow): Me => ({
    account: viewOf(account),
    rooms: rooms.listFor(account),
    roomLimit: account.owner ? null : config.roomsPerAccount,
    maxRoomHours: config.maxRoomHours,
  });

  api.get("/me", (req, res) => {
    res.json(me(requireAccount(req, res)));
  });

  api.post("/signup", async (req, res) => {
    if (!signUpTries.allow(address(req), config.now())) throw new Problem(429, "Too many tries. Wait ten minutes.");
    const { account, recovery } = await accounts.signUp(req.body ?? {});
    setSession(req, res, accounts.startSession(account));
    res.status(201).json({ recoveryCode: recovery, ...me(account) });
  });

  api.post("/signin", async (req, res) => {
    const { username, password } = req.body ?? {};
    const name = typeof username === "string" ? username.trim().toLowerCase() : "";
    if (!signInTries.allow(address(req), config.now()) || !nameTries.allow(name, config.now())) {
      throw new Problem(429, "Too many tries. Wait ten minutes, or use your recovery code.");
    }
    const account = await accounts.signIn(username, password);
    setSession(req, res, accounts.startSession(account));
    res.json(me(account));
  });

  api.post("/recover", async (req, res) => {
    if (!signUpTries.allow(address(req), config.now())) throw new Problem(429, "Too many tries. Wait ten minutes.");
    const { username, recoveryCode, password } = req.body ?? {};
    const { account, recovery } = await accounts.recover(username, recoveryCode, password);
    setSession(req, res, accounts.startSession(account));
    res.json({ recoveryCode: recovery, ...me(account) });
  });

  api.post("/signout", (req, res) => {
    accounts.endSession(readCookie(req, SESSION_COOKIE));
    clearSession(res).json({ ok: true });
  });

  api.patch("/me", (req, res) => {
    const account = requireAccount(req, res);
    accounts.rename(account, req.body?.name);
    res.json(me(store.account(account.id)!));
  });

  api.post("/me/password", async (req, res) => {
    const account = requireAccount(req, res);
    if (!signInTries.allow(address(req), config.now())) throw new Problem(429, "Too many tries. Wait ten minutes.");
    await accounts.changePassword(account, req.body?.current, req.body?.password, readCookie(req, SESSION_COOKIE));
    res.json({ ok: true });
  });

  api.post("/me/recovery", async (req, res) => {
    const account = requireAccount(req, res);
    if (!signInTries.allow(address(req), config.now())) throw new Problem(429, "Too many tries. Wait ten minutes.");
    await accounts.requirePassword(account, req.body?.password);
    res.json({ recoveryCode: accounts.newRecovery(account) });
  });

  api.delete("/me", async (req, res) => {
    const account = requireAccount(req, res);
    if (!signInTries.allow(address(req), config.now())) throw new Problem(429, "Too many tries. Wait ten minutes.");
    await accounts.requirePassword(account, req.body?.password);
    await rooms.forget(account);
    store.deleteAccount(account.id);
    clearSession(res).json({ ok: true });
  });

  // The owner hands out codes, and can help someone who lost both password and recovery code.
  const requireOwner = (req: Request, res: Response) => {
    const account = requireAccount(req, res);
    accounts.requireOwner(account);
    return account;
  };
  api.get("/admin", (req, res) => {
    requireOwner(req, res);
    res.json(accounts.adminView());
  });
  api.post("/admin/codes", (req, res) => {
    requireOwner(req, res);
    res.status(201).json({ code: accounts.makeCode(req.body?.uses) });
  });
  api.delete("/admin/codes/:code", (req, res) => {
    requireOwner(req, res);
    accounts.deleteCode(String(req.params.code));
    res.json({ ok: true });
  });
  api.post("/admin/accounts/:username/recovery", (req, res) => {
    requireOwner(req, res);
    res.json({ recoveryCode: accounts.newRecovery(accounts.byUsername(req.params.username)) });
  });
  api.delete("/admin/accounts/:username", async (req, res) => {
    const owner = requireOwner(req, res);
    const account = accounts.byUsername(req.params.username);
    if (account.id === owner.id) throw new Problem(409, "Delete your own account from the Account section instead.");
    await rooms.forget(account);
    store.deleteAccount(account.id);
    res.json({ ok: true });
  });

  api.get("/health", (_req, res) => {
    const parts = { database: store.healthy(), storage: storage.healthy() };
    const ok = parts.database && parts.storage;
    res.status(ok ? 200 : 503).json({ ok, ...parts });
  });

  const address = (req: Request) => (config.addressHeader && req.get(config.addressHeader)) || req.ip || "";
  const requirePasscode = (req: Request) => {
    const passcode: unknown = req.body?.passcode;
    if (!passcodeTries.allow(address(req), config.now())) throw new Problem(429, "Too many tries. Wait ten minutes.");
    if (typeof passcode !== "string" || !sameSecret(passcode.trim(), config.hostPasscode)) throw new Problem(401, "That host passcode is wrong.");
  };

  api.post("/setup", async (req, res) => {
    const account = accountOf(req, res);
    if (!account?.owner) requirePasscode(req);
    res.json(await setupReport(config, storage));
  });

  api.post("/rooms", (req, res) => {
    const account = requireAccount(req, res);
    const { title, hours } = req.body ?? {};
    const clean = title === undefined || title === "" ? "" : cleanName(typeof title === "string" ? title.slice(0, MAX_TITLE_LENGTH * 2) : null, MAX_TITLE_LENGTH);
    if (clean === null) throw new Problem(400, `Give the room a name of up to ${MAX_TITLE_LENGTH} characters, or leave it empty.`);
    if (typeof hours !== "number" || !(hours > 0) || hours > config.maxRoomHours) {
      throw new Problem(400, `A room can stay open for up to ${config.maxRoomHours} hours.`);
    }
    const { roomId, cookie } = rooms.create(account, clean, hours);
    setCookie(req, res, roomId, cookie);
    res.status(201).json({ roomId });
  });

  api.post("/rooms/:roomId/join", (req, res) => {
    if (!joinTries.allow(address(req), config.now())) throw new Problem(429, "Too many tries. Wait ten minutes.");
    const { roomId } = req.params;
    const { inviteKey, name } = req.body ?? {};
    try {
      who(req);
      res.json({ ok: true }); // Already inside: keep the same seat.
      return;
    } catch (error) {
      if (!(error instanceof Problem) || error.status !== 401) throw error;
    }
    const account = accountOf(req, res);
    // Signed in without a link: their own rooms, and rooms they were added to by username.
    if (account && typeof inviteKey !== "string") {
      setCookie(req, res, roomId, rooms.enter(roomId, account));
      return void res.status(201).json({ ok: true });
    }
    const clean = cleanName(name) ?? account?.name;
    if (!clean) throw new Problem(400, "Enter a name of up to 30 characters.");
    if (typeof inviteKey !== "string") throw new Problem(400, "This invite link is incomplete.");
    setCookie(req, res, roomId, rooms.join(roomId, inviteKey, clean, account));
    res.status(201).json({ ok: true });
  });

  api.post("/rooms/:roomId/guests", (req, res) => {
    const { room, member } = who(req);
    rooms.invite(room, member.id, accounts.byUsername(req.body?.username));
    res.status(201).json({ ok: true });
  });

  api.delete("/rooms/:roomId/guests/:username", (req, res) => {
    const { room, member } = who(req);
    rooms.uninvite(room, member.id, accounts.byUsername(req.params.username));
    res.json({ ok: true });
  });

  api.get("/rooms/:roomId/me", (req, res) => {
    who(req);
    res.json({ ok: true });
  });

  api.post("/rooms/:roomId/leave", (req, res) => {
    const { room, member } = who(req);
    rooms.leave(room, member.id);
    res.clearCookie(cookieName(room.id), { path: `/api/rooms/${room.id}` }).json({ ok: true });
  });

  api.delete("/rooms/:roomId", async (req, res) => {
    const { room, member } = who(req);
    rooms.requireHost(room, member.id);
    await rooms.end(room.id);
    res.clearCookie(cookieName(room.id), { path: `/api/rooms/${room.id}` }).json({ ok: true });
  });

  api.get("/rooms/:roomId/ice", async (req, res) => {
    who(req);
    res.json({ iceServers: await iceServers(config) });
  });

  api.post("/rooms/:roomId/video", async (req, res) => {
    const { room, member } = who(req);
    rooms.requireControl(room, member.id);
    res.status(201).json(await uploads.start(room, req.body ?? {}));
  });

  const offsetOf = (req: Request) => {
    const offset = Number(req.query.offset);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Problem(400, "Bad offset.");
    return offset;
  };

  api.post("/rooms/:roomId/video/:videoId/part", (req, res) => {
    const { room, member } = who(req);
    rooms.requireControl(room, member.id);
    res.json({ url: uploads.partLink(room, String(req.params.videoId), offsetOf(req)) });
  });

  api.put("/rooms/:roomId/video/:videoId", async (req, res) => {
    const { room, member } = who(req);
    rooms.requireControl(room, member.id);
    const offset = offsetOf(req);
    res.json({ received: await uploads.append(room, String(req.params.videoId), offset, req) });
  });

  api.post("/rooms/:roomId/video/:videoId/finish", async (req, res) => {
    const { room, member } = who(req);
    rooms.requireControl(room, member.id);
    await uploads.finish(room, String(req.params.videoId));
    res.json({ ok: true });
  });

  api.delete("/rooms/:roomId/video", async (req, res) => {
    const { room, member } = who(req);
    rooms.requireControl(room, member.id);
    await rooms.deleteVideo(room.id);
    rooms.broadcast(room.id);
    res.json({ ok: true });
  });

  api.post("/rooms/:roomId/subtitles", express.text({ limit: "3mb" }), async (req, res) => {
    const { room, member } = who(req);
    rooms.requireControl(room, member.id);
    const vtt = typeof req.body === "string" ? toVtt(req.body) : null;
    if (!vtt) throw new Problem(415, "No subtitles found in that file. Use an .srt or .vtt file. If you downloaded a .zip, open it first.");
    const name = String(req.query.name ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 200) || "Subtitles";
    await rooms.setSubtitles(room, { name, vtt });
    res.status(201).json({ ok: true });
  });

  api.delete("/rooms/:roomId/subtitles", async (req, res) => {
    const { room, member } = who(req);
    rooms.requireControl(room, member.id);
    await rooms.setSubtitles(room, null);
    res.json({ ok: true });
  });

  api.get("/rooms/:roomId/subtitles/:subtitlesId", async (req, res) => {
    const { room } = who(req);
    const id = store.video(room.id)?.subs_id;
    if (!id || id !== req.params.subtitlesId) throw new Problem(404, "These subtitles are gone.");
    res.set({ "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "private, max-age=3600" }).send(await storage.readSubtitles(id));
  });

  api.get("/rooms/:roomId/video/:videoId", (req, res, next) => {
    const { room, member } = who(req);
    const video = store.video(room.id);
    if (!video?.ready || video.id !== req.params.videoId) throw new Problem(404, "This video is gone.");
    if (storage instanceof BucketStorage) {
      // The link works until the room closes, so a long film never stops halfway.
      return void res.redirect(302, storage.viewLink(video.id, (room.expires_at - config.now()) / 1000));
    }
    rooms.trackStream(member.id, res);
    res.set({ "Content-Type": video.mime, "Cache-Control": "private, max-age=3600" });
    // sendFile answers Range requests, which is how a browser jumps around inside a video.
    res.sendFile(`${video.id}.video`, { root: storage.dir, cacheControl: false }, (error) => {
      if (error && !res.headersSent) next(error);
    });
  });

  api.use((_req, _res) => {
    throw new Problem(404, "Not found.");
  });
  app.use("/api", api);

  // ---- Web app ----

  const web = webDir();
  app.use("/assets", express.static(join(web, "assets"), { immutable: true, maxAge: "1y", fallthrough: false }));
  // Only the built web app is in this folder. Its one dot-folder, .well-known, tells Android that the app belongs to this site.
  app.use(express.static(web, { index: false, dotfiles: "allow" }));
  app.get(["/", "/check", "/r/:roomId", "/signup", "/signin", "/recover", "/account"], (_req, res) => res.set("Cache-Control", "no-cache").sendFile("index.html", { root: web, cacheControl: false }));

  app.use((error: Error & { status?: number }, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent || (req.destroyed && !req.complete)) return void res.destroy();
    if (error instanceof BucketError) {
      console.error(error.message);
      error = new Problem(502, "The film storage isn't working right now. Try again in a minute. If it keeps failing, the host can run the setup check.");
    }
    const status = error.status && error.status >= 400 && error.status < 500 || error instanceof Problem ? error.status! : 500;
    if (status === 500) console.error(`${req.method} ${req.path} failed:`, error);
    const message = error instanceof Problem ? error.message : status === 500 ? "Something went wrong on the server." : "That request isn't valid.";
    // Unread upload data would confuse the next request on this connection.
    if (!req.complete) res.set("Connection", "close");
    res.status(status).json({ error: message, ...(error instanceof Problem ? error.extra : {}) });
  });

  // ---- Live connections ----

  const server = createServer(app);
  server.requestTimeout = 10 * 60_000; // One upload piece on a slow connection.
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const alive = new WeakSet<WebSocket>();
  let closing = false;

  server.on("upgrade", (req: IncomingMessage, socket, head) => {
    const refuse = (line: string) => socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    const roomId = SOCKET_PATH.exec(new URL(req.url ?? "/", "http://x").pathname)?.[1];
    if (!roomId) return refuse("404 Not Found");
    if (!sameOrigin(req, true, config.siteOrigin)) return refuse("403 Forbidden");
    try {
      const member = rooms.authenticate(roomId, readCookie(req, cookieName(roomId)));
      sockets.handleUpgrade(req, socket, head, (ws) => serve(ws, roomId, member.id));
    } catch (error) {
      refuse(error instanceof Problem && error.status === 404 ? "404 Not Found" : "401 Unauthorized");
    }
  });

  function serve(ws: WebSocket, roomId: string, memberId: string) {
    const messages = new RateLimiter(300, 5_000);
    alive.add(ws);
    ws.on("pong", () => alive.add(ws));
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      if (!closing) rooms.disconnect(roomId, memberId, ws);
    });
    ws.on("message", (data, isBinary) => {
      if (isBinary || !messages.allow("", Date.now())) return;
      try {
        handle(ws, roomId, memberId, JSON.parse(String(data)) as ClientMessage);
      } catch (error) {
        if (error instanceof SyntaxError) return;
        if (!(error instanceof Problem)) console.error("Message failed:", error);
        ws.send(JSON.stringify({ t: "error", message: error instanceof Problem ? error.message : "Something went wrong on the server." }));
      }
    });
    rooms.connect(roomId, memberId, ws);
  }

  /** Every message is checked against the database again: a role can change at any time. */
  function handle(ws: WebSocket, roomId: string, memberId: string, m: ClientMessage) {
    if (typeof m !== "object" || m === null) return;
    if (m.t === "ping") {
      if (typeof m.sent === "number") ws.send(JSON.stringify({ t: "pong", sent: m.sent, now: config.now() }));
      return;
    }
    const room = rooms.room(roomId);
    const member = store.member(roomId, memberId);
    if (!member) return;
    switch (m.t) {
      case "chat": {
        const text = cleanChat(m.text);
        if (!text) return;
        if (!chatPace.allow(memberId, config.now())) throw new Problem(429, "You're sending messages too quickly. Wait a few seconds.");
        return rooms.chat(roomId, member, text);
      }
      case "play":
      case "pause":
        return rooms.control(room, memberId, m.t);
      case "seek":
        if (Number.isFinite(m.position)) rooms.control(room, memberId, "seek", m.position);
        return;
      case "skip":
        if (Number.isFinite(m.seconds)) rooms.control(room, memberId, "skip", m.seconds);
        return;
      case "delegate":
        if (m.memberId === null || typeof m.memberId === "string") rooms.setDelegate(room, memberId, m.memberId);
        return;
      case "remove":
        if (typeof m.memberId === "string") rooms.remove(room, memberId, m.memberId);
        return;
      case "status":
        return rooms.setStatus(roomId, memberId, { inVoice: m.inVoice === true, muted: m.muted === true, buffering: m.buffering === true });
      case "signal": {
        // Voice set-up data passes between two members of the same room; the server never reads it.
        if (typeof m.to !== "string" || typeof m.signal !== "object" || m.signal === null) return;
        const { description, candidate, restart } = m.signal;
        const signal: Signal = { ...(description && { description }), ...(candidate && { candidate }), ...(restart && { restart: true }) };
        return rooms.sendTo(roomId, m.to, { t: "signal", from: memberId, signal });
      }
    }
  }

  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (!alive.has(ws)) ws.terminate();
      else {
        alive.delete(ws);
        ws.ping();
      }
    }
  }, HEARTBEAT_MS);
  const sweep = () => (backup?.keepPosition(rooms.isPlaying()), accounts.sweep(), rooms.sweep()).catch((error) => console.error("Clean-up failed:", error));
  const sweeper = setInterval(sweep, SWEEP_MS);

  return {
    server,
    store,
    storage,
    sweep: () => rooms.sweep(),
    async listen() {
      if (storage instanceof BucketStorage) {
        await backup!.restore().catch((error: Error) => {
          throw new Error(`${error.message}. Check the three TIGRIS settings, and that the key's role for this bucket is Editor.`);
        });
        // Not fatal: the setup check explains what is wrong.
        await storage.prepare(config.siteOrigin).catch((error: Error) => console.error(error.message));
      }
      await rooms.sweep();
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, resolve);
      });
    },
    async close() {
      closing = true;
      clearInterval(heartbeat);
      clearInterval(sweeper);
      for (const ws of sockets.clients) ws.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await backup?.close();
      store.close();
    },
  };
}
