import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BucketConfig } from "./bucket.ts";

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  /** Set when films live in an online bucket instead of on this computer. */
  bucket: BucketConfig | null;
  /** Most film bytes to keep in the bucket at once. */
  bucketLimitBytes: number;
  /** This site's own address when hosted online, such as https://name.onrender.com. */
  siteOrigin: string | null;
  /** Needed to open a room. Joining needs only an invite link. */
  hostPasscode: string;
  maxUploadBytes: number;
  maxRoomHours: number;
  /** Open rooms each account may have at once. The owner has no limit. */
  roomsPerAccount: number;
  /** Passed to Express "trust proxy": which proxies may state the visitor's real address. */
  trustProxy: string | number;
  /** A header in which the host's own network states the visitor's address. */
  addressHeader: string | null;
  stunUrls: string[];
  turn: { urls: string[]; username: string; credential: string } | null;
  meteredTurn: { domain: string; apiKey: string } | null;
  cloudflareTurn: { keyId: string; apiToken: string } | null;
  /** The address guests use, when it differs from the one the host has open. Set while sharing. */
  publicUrl: string | null;
  /** Replaced in tests. */
  now: () => number;
}

function positiveNumber(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number, but it is "${raw}"`);
  return value;
}

function loadBucket(): BucketConfig | null {
  const { TIGRIS_BUCKET, TIGRIS_ACCESS_KEY_ID, TIGRIS_SECRET_ACCESS_KEY } = process.env;
  const missing = Object.entries({ TIGRIS_BUCKET, TIGRIS_ACCESS_KEY_ID, TIGRIS_SECRET_ACCESS_KEY }).filter(([, v]) => !v?.trim()).map(([k]) => k);
  if (missing.length === 3) return null;
  if (missing.length) throw new Error(`these settings are missing: ${missing.join(", ")}`);
  const bucket = TIGRIS_BUCKET!.trim();
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error("TIGRIS_BUCKET should be the bucket's name: small letters, numbers and dashes only");
  return {
    endpoint: process.env.S3_ENDPOINT?.trim() || "https://t3.storage.dev",
    bucket,
    region: "auto",
    accessKeyId: TIGRIS_ACCESS_KEY_ID!.trim(),
    secretAccessKey: TIGRIS_SECRET_ACCESS_KEY!.trim(),
  };
}

const list = (raw: string | undefined) => (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** Uses HOST_PASSCODE if set; otherwise makes one once and keeps it in the data folder. */
function loadPasscode(dataDir: string): string {
  const fromEnv = process.env.HOST_PASSCODE?.trim();
  if (fromEnv) {
    if (fromEnv.length < 8) throw new Error("HOST_PASSCODE must have at least 8 characters");
    return fromEnv;
  }
  const file = join(dataDir, "host-passcode.txt");
  if (existsSync(file)) {
    const saved = readFileSync(file, "utf8").trim();
    if (saved) return saved;
  }
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  // 31 letters: reject bytes past the last full multiple so every letter is equally likely.
  let made = "";
  while (made.length < 12) for (const b of randomBytes(16)) if (b < 248 && made.length < 12) made += alphabet[b % 31];
  const passcode = `${made.slice(0, 4)}-${made.slice(4, 8)}-${made.slice(8)}`;
  writeFileSync(file, passcode + "\n", { mode: 0o600 });
  return passcode;
}

export function loadConfig(): Config {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const dataDir = resolve(process.env.DATA_DIR?.trim() || "data");
  mkdirSync(dataDir, { recursive: true });

  // Render sets these itself.
  const onRender = !!process.env.RENDER;
  const siteName = process.env.RENDER_EXTERNAL_HOSTNAME?.trim();
  const bucket = loadBucket();
  if (onRender && !bucket) throw new Error("these settings are missing: TIGRIS_BUCKET, TIGRIS_ACCESS_KEY_ID, TIGRIS_SECRET_ACCESS_KEY");
  if (onRender && !process.env.HOST_PASSCODE?.trim()) throw new Error("this setting is missing: HOST_PASSCODE");

  const turnUrls = list(process.env.TURN_URLS);
  const { TURN_USERNAME, TURN_CREDENTIAL, METERED_DOMAIN, METERED_API_KEY, CLOUDFLARE_TURN_KEY_ID, CLOUDFLARE_TURN_API_TOKEN } = process.env;
  if (turnUrls.length && !(TURN_USERNAME && TURN_CREDENTIAL)) {
    throw new Error("TURN_URLS is set, so TURN_USERNAME and TURN_CREDENTIAL are needed too");
  }
  const meteredDomain = METERED_DOMAIN?.trim().replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (!meteredDomain !== !METERED_API_KEY?.trim()) throw new Error("METERED_DOMAIN and METERED_API_KEY are needed together");
  // The key is sent to this address, so only Metered's own addresses are accepted.
  if (meteredDomain && !/^[a-z0-9-]+\.metered\.(live|ca)$/i.test(meteredDomain)) throw new Error("METERED_DOMAIN should look like yourapp.metered.live");
  const proxy = process.env.TRUST_PROXY?.trim() || (onRender ? "1" : "loopback");
  return {
    // Loopback by default: only this computer, and a tunnel running on it, can reach the server.
    host: process.env.HOST?.trim() || (onRender ? "0.0.0.0" : "127.0.0.1"),
    port: positiveNumber("PORT", 3000),
    dataDir,
    bucket,
    bucketLimitBytes: positiveNumber("STORAGE_LIMIT_GB", 4.5) * 1e9,
    siteOrigin: siteName ? `https://${siteName}` : null,
    hostPasscode: loadPasscode(dataDir),
    maxUploadBytes: positiveNumber("MAX_UPLOAD_MB", 4096) * 1024 * 1024,
    maxRoomHours: positiveNumber("MAX_ROOM_HOURS", 24),
    roomsPerAccount: positiveNumber("ROOMS_PER_ACCOUNT", 2),
    trustProxy: /^\d+$/.test(proxy) ? Number(proxy) : proxy,
    addressHeader: onRender ? "cf-connecting-ip" : null,
    stunUrls: list(process.env.STUN_URLS ?? "stun:stun.cloudflare.com:3478,stun:stun.l.google.com:19302"),
    turn: turnUrls.length ? { urls: turnUrls, username: TURN_USERNAME!, credential: TURN_CREDENTIAL! } : null,
    meteredTurn: meteredDomain ? { domain: meteredDomain, apiKey: METERED_API_KEY!.trim() } : null,
    cloudflareTurn:
      CLOUDFLARE_TURN_KEY_ID && CLOUDFLARE_TURN_API_TOKEN
        ? { keyId: CLOUDFLARE_TURN_KEY_ID, apiToken: CLOUDFLARE_TURN_API_TOKEN }
        : null,
    publicUrl: null,
    now: Date.now,
  };
}
