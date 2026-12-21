import { createWriteStream } from "node:fs";
import type { Request } from "express";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CHUNK_BYTES, HEAD_BYTES } from "../shared/protocol.ts";
import type { Config } from "./config.ts";
import { Problem } from "./problem.ts";
import type { Rooms } from "./rooms.ts";
import { newToken } from "./security.ts";
import { BucketStorage, DiskStorage } from "./storage.ts";
import type { RoomRow, VideoRow } from "./store.ts";

/** Decides the type from the file's own first bytes, never from what the browser claims. */
export function detectVideoType(head: Buffer): string | null {
  if (head.length >= 12 && head.toString("latin1", 4, 8) === "ftyp") return "video/mp4";
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3 && head.includes("webm")) return "video/webm";
  return null;
}
const WRONG_TYPE = "Browsers can't play this file. Use an MP4 or WebM video.";

/** Receives one video per room, in ordered pieces, so an interrupted upload can carry on. */
export class Uploads {
  private busy = new Set<string>();
  private rooms: Rooms;
  private config: Config;
  constructor(rooms: Rooms, config: Config) {
    this.rooms = rooms;
    this.config = config;
  }

  private current(room: RoomRow, videoId: string): VideoRow {
    const video = this.rooms.store.video(room.id);
    if (!video || video.id !== videoId) throw new Problem(404, "This upload was cancelled or replaced.");
    return video;
  }

  async start(room: RoomRow, body: Record<string, unknown>) {
    const { store, storage } = this.rooms;
    const { size, duration, head } = body;
    const name = typeof body.name === "string" ? body.name.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 200) : "";
    if (!name || typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) throw new Problem(400, "That file can't be read.");
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0 || duration > 86_400) {
      throw new Problem(400, "The length of this video can't be read.");
    }
    if (size > this.config.maxUploadBytes) {
      throw new Problem(413, `This video is too big. The limit is ${Math.floor(this.config.maxUploadBytes / 1024 / 1024)} MB.`);
    }
    // Checked now to save a long upload for nothing, and again from the stored film at the end.
    const mime = typeof head === "string" ? detectVideoType(Buffer.from(head, "base64")) : null;
    if (!mime) throw new Problem(415, WRONG_TYPE);

    await this.rooms.deleteVideo(room.id);
    this.rooms.broadcast(room.id);
    await storage.requireSpace(size, store.videos());
    const id = newToken(12);
    const uploadId = await storage.create(id, mime);
    // The room may have ended, or another upload begun, while storage was busy.
    if (!store.room(room.id) || store.video(room.id)) {
      await storage.remove({ id, upload_id: uploadId, ready: 0 });
      throw new Problem(409, "Another upload has just started, or the room ended.");
    }
    store.addVideo({ id, roomId: room.id, name, size, duration, mime, uploadId });
    this.rooms.broadcast(room.id);
    return { videoId: id, direct: storage instanceof BucketStorage };
  }

  private progress(room: RoomRow, video: VideoRow, received: number) {
    this.rooms.store.setReceived(video.id, received);
    this.rooms.broadcast(room.id);
  }

  /** Online storage: a link for the browser to send one part directly. Asking for a part means that those before it arrived. */
  partLink(room: RoomRow, videoId: string, offset: number) {
    const video = this.current(room, videoId);
    const { storage } = this.rooms;
    if (!(storage instanceof BucketStorage) || video.ready) throw new Problem(409, "This upload doesn't take parts.");
    if (offset % CHUNK_BYTES || offset >= video.size) throw new Problem(400, "Bad offset.");
    if (offset > video.received) this.progress(room, video, offset);
    return storage.partLink(video, offset / CHUNK_BYTES + 1);
  }

  /** Disk storage: writes one piece. `offset` must be exactly where the last confirmed piece ended. */
  async append(room: RoomRow, videoId: string, offset: number, req: Request) {
    const video = this.current(room, videoId);
    const { storage } = this.rooms;
    if (!(storage instanceof DiskStorage) || video.ready) throw new Problem(409, "This upload doesn't take pieces.");
    if (this.busy.has(videoId)) throw new Problem(409, "A piece is still being saved.", { received: video.received });
    if (offset !== video.received) throw new Problem(409, "Out of step.", { received: video.received });
    const limit = Math.min(CHUNK_BYTES, video.size - video.received);
    let written = 0;
    const cap = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        written += chunk.length;
        if (written > limit) done(new Problem(413, "This piece is too big."));
        else done(null, chunk);
      },
    });
    this.busy.add(videoId);
    try {
      await pipeline(req, cap, createWriteStream(storage.path(videoId), { flags: "r+", start: offset }));
      this.current(room, videoId);
      this.progress(room, video, offset + written);
      return offset + written;
    } finally {
      this.busy.delete(videoId);
    }
  }

  async finish(room: RoomRow, videoId: string) {
    const video = this.current(room, videoId);
    if (video.ready) return;
    const { storage } = this.rooms;
    if (this.busy.has(videoId)) throw new Problem(409, "The upload is being checked already.");
    this.busy.add(videoId);
    try {
      if (storage instanceof BucketStorage) await storage.complete(video);
      else if (video.received !== video.size) throw new Problem(409, "The upload isn't complete yet.", { received: video.received });
      if (detectVideoType(await storage.firstBytes(videoId, HEAD_BYTES)) !== video.mime) {
        await this.rooms.deleteVideo(room.id);
        this.rooms.broadcast(room.id);
        throw new Problem(415, WRONG_TYPE);
      }
      this.current(room, videoId);
      this.rooms.store.finishVideo(videoId);
      this.rooms.broadcast(room.id);
    } finally {
      this.busy.delete(videoId);
    }
  }
}
