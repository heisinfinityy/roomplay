import { createReadStream, accessSync, constants, mkdirSync, readdirSync, rmSync } from "node:fs";
import { readFile, rm, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CHUNK_BYTES } from "../shared/protocol.ts";
import { Bucket, BucketError, type BucketConfig } from "./bucket.ts";
import { Problem } from "./problem.ts";
import type { VideoRow } from "./store.ts";

/** Kept free so that a big video can't fill the disk completely. */
const DISK_RESERVE = 300 * 1024 * 1024;
const PREFIX = "videos/";
/** The files a video needs: the film and, if there are any, its subtitles. */
const subsFile = (id: string) => `${id}.vtt`;

/** Films as files on this computer. */
export class DiskStorage {
  readonly dir: string;
  constructor(dataDir: string) {
    this.dir = join(dataDir, "videos");
    mkdirSync(this.dir, { recursive: true });
  }
  path = (id: string) => join(this.dir, `${id}.video`);

  healthy() {
    try {
      accessSync(this.dir, constants.R_OK | constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }
  async requireSpace(size: number) {
    const disk = await statfs(this.dir);
    if (disk.bavail * disk.bsize - size < DISK_RESERVE) throw new Problem(507, "The computer running ROOMPLAY doesn't have enough free space for this video.");
  }
  async create(id: string) {
    await writeFile(this.path(id), "", { mode: 0o600 });
    return "";
  }
  async firstBytes(id: string, count: number) {
    const chunks: Buffer[] = [];
    for await (const chunk of createReadStream(this.path(id), { end: count - 1 })) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }
  saveSubtitles = (id: string, text: string) => writeFile(join(this.dir, subsFile(id)), text, { mode: 0o600 });
  readSubtitles = (id: string) => readFile(join(this.dir, subsFile(id)), "utf8");
  removeSubtitles = (id: string) => rm(join(this.dir, subsFile(id)), { force: true }).catch(() => {});

  /** If the file is still open, the next sweep removes it. */
  async remove(video: Pick<VideoRow, "id">) {
    await rm(this.path(video.id), { force: true }).catch(() => {});
  }
  /** Deletes files that no room refers to. */
  async sweep(videos: VideoRow[]) {
    const known = new Set(videos.flatMap((v) => [`${v.id}.video`, subsFile(v.subs_id)]));
    for (const file of readdirSync(this.dir)) {
      if (known.has(file)) continue;
      try {
        rmSync(join(this.dir, file), { force: true });
      } catch (error) {
        console.warn(`Could not delete ${file} yet: ${(error as Error).message}`);
      }
    }
  }
}

/** Films in an online bucket. Browsers send and play them directly, so they never pass through this server. */
export class BucketStorage {
  readonly bucket: Bucket;
  private limit: number;
  /** Listing the bucket counts against the free allowance, so it happens only at start and after a failed deletion. */
  private needsSweep = true;

  constructor(config: BucketConfig, limitBytes: number) {
    this.bucket = new Bucket(config);
    this.limit = limitBytes;
  }
  key = (id: string) => `${PREFIX}${id}`;
  healthy = () => this.bucket.healthy;

  async prepare(origin: string | null) {
    if (origin) await this.bucket.allowOrigin(origin);
    // Rooms last at most a day, so two days never cuts a film short.
    await this.bucket.expireAfter(PREFIX, 2);
  }

  /** Keeps the total under the free allowance, so storage can never start to cost money. */
  async requireSpace(size: number, videos: VideoRow[]) {
    const used = videos.reduce((sum, v) => sum + v.size, 0);
    const gb = (bytes: number) => (Math.max(0, bytes) / 1e9).toFixed(1);
    if (used + size > this.limit) throw new Problem(507, `The free film storage has ${gb(this.limit - used)} GB left. This video needs ${gb(size)} GB. End other rooms first, or use a smaller file.`);
  }
  create = (id: string, mime: string) => this.bucket.startUpload(this.key(id), mime);
  firstBytes = (id: string, count: number) => this.bucket.firstBytes(this.key(id), count);
  partLink = (video: VideoRow, part: number) => this.bucket.partLink(this.key(video.id), video.upload_id, part);
  viewLink = (id: string, seconds: number) => this.bucket.link("GET", this.key(id), Math.max(60, seconds));

  saveSubtitles = (id: string, text: string) => this.bucket.put(this.key(subsFile(id)), text, "text/vtt; charset=utf-8");
  async readSubtitles(id: string) {
    const text = await this.bucket.read(this.key(subsFile(id)));
    if (text === null) throw new Problem(404, "These subtitles are gone.");
    return text;
  }
  removeSubtitles = (id: string) =>
    this.bucket.remove(this.key(subsFile(id))).catch((error: Error) => {
      console.error(error.message);
      this.needsSweep = true;
    });

  /** Joins the parts into one film. If some are missing, says how far the upload really got. */
  async complete(video: VideoRow) {
    const parts = await this.bucket.parts(this.key(video.id), video.upload_id).catch((error) => {
      // The parts are gone once joined: an earlier try got that far, and the check that follows confirms the film exists.
      if (error instanceof BucketError && error.answer === 404) return null;
      throw error;
    });
    if (!parts) return;
    let received = 0;
    for (const [i, part] of parts.entries()) {
      if (part.number !== i + 1 || part.size !== Math.min(CHUNK_BYTES, video.size - received)) break;
      received += part.size;
    }
    if (received !== video.size || parts.length !== Math.ceil(video.size / CHUNK_BYTES)) throw new Problem(409, "The upload isn't complete yet.", { received });
    await this.bucket.finishUpload(this.key(video.id), video.upload_id, parts);
  }

  async remove(video: Pick<VideoRow, "id" | "upload_id" | "ready">) {
    try {
      if (!video.ready) await this.bucket.cancelUpload(this.key(video.id), video.upload_id);
      // An upload that was just joined is an object already, although it isn't marked ready.
      await this.bucket.remove(this.key(video.id));
    } catch (error) {
      if (error instanceof BucketError && error.answer === 404) return void this.bucket.remove(this.key(video.id)).catch(() => (this.needsSweep = true));
      console.error((error as Error).message);
      this.needsSweep = true;
    }
  }
  async sweep(videos: VideoRow[]) {
    if (!this.needsSweep) return;
    const known = new Set(videos.flatMap((v) => [this.key(v.id), this.key(subsFile(v.subs_id))]));
    const uploads = new Set(videos.map((v) => v.upload_id));
    for (const key of await this.bucket.list(PREFIX)) if (!known.has(key)) await this.bucket.remove(key);
    for (const key of await this.bucket.list("check/")) await this.bucket.remove(key);
    for (const { key, id } of await this.bucket.unfinishedUploads()) if (!uploads.has(id)) await this.bucket.cancelUpload(key, id);
    this.needsSweep = false;
  }
}

export type VideoStorage = DiskStorage | BucketStorage;
