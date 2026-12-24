import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { MAX_CHAT_LENGTH, MAX_NAME_LENGTH } from "../shared/protocol.ts";

export const newToken = (bytes = 24) => randomBytes(bytes).toString("base64url");
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");

/** Compares two secrets without leaking, through timing, how much of a guess was right. */
export function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

export const cookieName = (roomId: string) => `rp_${roomId}`;

export function readCookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** True when the request comes from a page on this same site. A missing Origin is fine only for plain requests. */
export function sameOrigin(req: IncomingMessage, required: boolean, site: string | null = null): boolean {
  const { origin, host } = req.headers;
  if (!origin) return !required;
  if (origin === site) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function cleanName(raw: unknown, max = MAX_NAME_LENGTH): string | null {
  if (typeof raw !== "string") return null;
  // Control and direction-changing characters could disguise one name as another.
  const name = raw.normalize("NFC").replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();
  return name && [...name].length <= max ? name : null;
}

export function cleanChat(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // Invisible direction marks could make a message read differently from what was typed. Joiners stay: emoji need them.
  const text = raw.normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  return text && [...text].length <= MAX_CHAT_LENGTH ? text : null;
}

/** Counts events per key in a sliding window. Enough for one small server; it resets on restart. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private limit: number;
  private windowMs: number;
  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }
  allow(key: string, now: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    const ok = recent.length < this.limit;
    if (ok) recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 5000) {
      for (const [k, times] of this.hits) if (times.every((t) => now - t >= this.windowMs)) this.hits.delete(k);
    }
    return ok;
  }
}
