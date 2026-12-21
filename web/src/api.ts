import { CHUNK_BYTES, HEAD_BYTES } from "../../shared/protocol.ts";

export class ApiError extends Error {
  status: number;
  body: { received?: number };
  constructor(status: number, message: string, body: { received?: number } = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export async function api<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      signal,
      // A Blob brings its own type.
      headers: body === undefined || body instanceof Blob ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, "Can't reach the room. Check your connection.");
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; received?: number };
  if (!res.ok) throw new ApiError(res.status, data.error ?? "Something went wrong. Try again.", data);
  return data;
}

/** Opens the file in this browser first: it gives the length, and catches files that won't play before a long upload. */
export function readDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    const finish = (run: () => void) => {
      clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
      run();
    };
    const fail = () => finish(() => reject(new Error("This browser can't play that file. Use an MP4 with H.264 video and AAC sound.")));
    const timer = setTimeout(fail, 20_000);
    video.preload = "auto";
    video.muted = true;
    video.onerror = fail;
    video.onloadeddata = () => {
      const { duration, videoWidth } = video;
      if (!Number.isFinite(duration) || duration <= 0 || !videoWidth) fail();
      else finish(() => resolve(duration));
    };
    video.src = url;
  });
}

/** Sends one piece straight to the online storage. */
async function putPiece(url: string, piece: Blob, signal: AbortSignal) {
  // A phone that changes network can leave a request hanging, so each piece has a time limit.
  const control = new AbortController();
  const stop = () => control.abort();
  const timer = setTimeout(stop, 5 * 60_000);
  signal.addEventListener("abort", stop);
  try {
    const res = await fetch(url, { method: "PUT", body: piece, signal: control.signal });
    if (!res.ok) throw new Error(String(res.status));
  } catch {
    signal.throwIfAborted();
    throw new ApiError(0, "Can't reach the film storage. Check your connection. If it keeps failing, run the setup check.");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

async function base64Head(file: File) {
  const bytes = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  return btoa(String.fromCharCode(...bytes));
}

/** Sends the file in pieces. If the connection drops, it carries on from the last piece that arrived. */
export async function uploadVideo(roomId: string, file: File, duration: number, signal: AbortSignal, onProgress: (sent: number) => void) {
  const about = { name: file.name, size: file.size, duration, head: await base64Head(file) };
  const { videoId, direct } = await api<{ videoId: string; direct: boolean }>("POST", `/rooms/${roomId}/video`, about, signal);
  const path = `/rooms/${roomId}/video/${videoId}`;
  let sent = 0;
  let failures = 0;
  for (;;) {
    try {
      while (sent < file.size) {
        const piece = file.slice(sent, sent + CHUNK_BYTES);
        if (direct) {
          const { url } = await api<{ url: string }>("POST", `${path}/part?offset=${sent}`, undefined, signal);
          await putPiece(url, piece, signal);
          sent += piece.size;
        } else {
          sent = (await api<{ received: number }>("PUT", `${path}?offset=${sent}`, piece, signal)).received;
        }
        failures = 0;
        onProgress(sent);
      }
      return void (await api("POST", `${path}/finish`, undefined, signal));
    } catch (error) {
      if (signal.aborted || !(error instanceof ApiError)) throw error;
      if (error.status === 409 && error.body.received !== undefined) sent = error.body.received;
      else if (error.status !== 0 && error.status < 500) throw error;
      if (++failures > 8) throw error;
      await new Promise((r) => setTimeout(r, Math.min(15_000, 500 * 2 ** failures)));
      signal.throwIfAborted();
    }
  }
}

/** Subtitle files come in several encodings. Reading one wrongly would turn letters such as ẹ or é into nonsense. */
export function decodeText(bytes: ArrayBuffer): string {
  const [a, b] = new Uint8Array(bytes);
  if (a === 0xff && b === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export async function sendSubtitles(roomId: string, file: File) {
  if (file.size > 3_000_000) throw new Error("That file is too big to be subtitles. Use an .srt or .vtt file.");
  const text = new Blob([decodeText(await file.arrayBuffer())], { type: "text/plain;charset=utf-8" });
  await api("POST", `/rooms/${roomId}/subtitles?name=${encodeURIComponent(file.name)}`, text);
}

/** Keeps the phone's screen on: a phone that locks itself stops the upload. Returns a way to let go. */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let done = false;
  const take = () => {
    if (done || document.visibilityState !== "visible") return;
    navigator.wakeLock?.request("screen").then((got) => (done ? void got.release() : (lock = got)), () => {});
  };
  take();
  // The browser drops the lock whenever the page is hidden.
  document.addEventListener("visibilitychange", take);
  return () => {
    done = true;
    document.removeEventListener("visibilitychange", take);
    void lock?.release();
  };
}
