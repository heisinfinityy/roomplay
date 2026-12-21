import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CHAT_KEPT, type ChatMessage } from "../shared/protocol.ts";

export interface RoomRow {
  id: string;
  invite_key: string;
  host_id: string;
  delegate_id: string | null;
  expires_at: number;
  playing: number;
  position: number;
  position_at: number;
}
export interface MemberRow {
  id: string;
  room_id: string;
  name: string;
  secret_hash: string;
  last_seen: number;
}
export interface VideoRow {
  id: string;
  room_id: string;
  name: string;
  size: number;
  received: number;
  duration: number;
  mime: string;
  ready: number;
  /** The bucket's name for an upload in parts. Empty when films are kept on disk. */
  upload_id: string;
  /** Empty when there are no subtitles. */
  subs_id: string;
  subs_name: string;
}
export interface Snapshot {
  rooms: RoomRow[];
  members: MemberRow[];
  videos: VideoRow[];
  /** Missing in copies saved before version 0.3. */
  chat?: ChatRow[];
}
interface ChatRow {
  id: number;
  room_id: string;
  member_id: string;
  name: string;
  text: string;
  at: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, invite_key TEXT NOT NULL, host_id TEXT NOT NULL, delegate_id TEXT,
  expires_at INTEGER NOT NULL, playing INTEGER NOT NULL DEFAULT 0,
  position REAL NOT NULL DEFAULT 0, position_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  name TEXT NOT NULL, secret_hash TEXT NOT NULL, last_seen INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS members_by_room ON members(room_id);
CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL UNIQUE REFERENCES rooms(id) ON DELETE CASCADE,
  name TEXT NOT NULL, size INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0,
  duration REAL NOT NULL, mime TEXT, ready INTEGER NOT NULL DEFAULT 0, upload_id TEXT NOT NULL DEFAULT '',
  subs_id TEXT NOT NULL DEFAULT '', subs_name TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS chat_by_room ON chat(room_id);`;

/** Room records in SQLite: a file in the data folder, or only in memory when there is no lasting disk. */
export class Store {
  /** Called after every change. Chat can wait a little longer to be saved than the rest. */
  onChange: (kind?: "chat") => void = () => {};
  private db: DatabaseSync;

  constructor(dataDir: string | null) {
    this.db = new DatabaseSync(dataDir ? join(dataDir, "roomplay.db") : ":memory:");
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    // Databases from earlier versions lack these columns.
    const present = this.all<{ name: string }>("PRAGMA table_info(videos)").map((c) => c.name);
    for (const name of ["upload_id", "subs_id", "subs_name"]) {
      if (!present.includes(name)) this.db.exec(`ALTER TABLE videos ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
    }
  }

  private get<T>(sql: string, ...args: (string | number | null)[]) {
    return this.db.prepare(sql).get(...args) as T | undefined;
  }
  private all<T>(sql: string, ...args: (string | number | null)[]) {
    return this.db.prepare(sql).all(...args) as T[];
  }
  private run(sql: string, ...args: (string | number | null)[]) {
    this.db.prepare(sql).run(...args);
    this.onChange();
  }

  healthy() {
    try {
      return this.get<{ ok: number }>("SELECT 1 AS ok")?.ok === 1;
    } catch {
      return false;
    }
  }
  close() {
    this.db.close();
  }

  // Rooms
  room = (id: string) => this.get<RoomRow>("SELECT * FROM rooms WHERE id = ?", id);
  expiredRooms = (now: number) => this.all<RoomRow>("SELECT * FROM rooms WHERE expires_at <= ?", now);
  addRoom(id: string, inviteKey: string, hostId: string, expiresAt: number, now: number) {
    this.run("INSERT INTO rooms (id, invite_key, host_id, expires_at, position_at) VALUES (?,?,?,?,?)", id, inviteKey, hostId, expiresAt, now);
  }
  deleteRoom = (id: string) => this.run("DELETE FROM rooms WHERE id = ?", id);
  setInviteKey = (id: string, key: string) => this.run("UPDATE rooms SET invite_key = ? WHERE id = ?", key, id);
  setDelegate = (id: string, memberId: string | null) => this.run("UPDATE rooms SET delegate_id = ? WHERE id = ?", memberId, id);
  setPlayback(id: string, playing: boolean, position: number, at: number) {
    this.run("UPDATE rooms SET playing = ?, position = ?, position_at = ? WHERE id = ?", playing ? 1 : 0, position, at, id);
  }

  // Members
  member = (roomId: string, id: string) => this.get<MemberRow>("SELECT * FROM members WHERE room_id = ? AND id = ?", roomId, id);
  members = (roomId: string) => this.all<MemberRow>("SELECT * FROM members WHERE room_id = ? ORDER BY rowid", roomId);
  addMember(id: string, roomId: string, name: string, secretHash: string, now: number) {
    this.run("INSERT INTO members (id, room_id, name, secret_hash, last_seen) VALUES (?,?,?,?,?)", id, roomId, name, secretHash, now);
  }
  deleteMember = (id: string) => this.run("DELETE FROM members WHERE id = ?", id);
  touchMember = (id: string, now: number) => this.run("UPDATE members SET last_seen = ? WHERE id = ?", now, id);

  // Chat
  chat = (roomId: string) =>
    this.all<ChatMessage>("SELECT id, member_id AS memberId, name, text, at FROM chat WHERE room_id = ? ORDER BY id", roomId);
  addChat(roomId: string, memberId: string, name: string, text: string, at: number): ChatMessage {
    const { lastInsertRowid } = this.db.prepare("INSERT INTO chat (room_id, member_id, name, text, at) VALUES (?,?,?,?,?)").run(roomId, memberId, name, text, at);
    this.db.prepare("DELETE FROM chat WHERE room_id = ? AND id NOT IN (SELECT id FROM chat WHERE room_id = ? ORDER BY id DESC LIMIT ?)").run(roomId, roomId, CHAT_KEPT);
    this.onChange("chat");
    return { id: Number(lastInsertRowid), memberId, name, text, at };
  }

  // Videos
  video = (roomId: string) => this.get<VideoRow>("SELECT * FROM videos WHERE room_id = ?", roomId);
  addVideo(v: { id: string; roomId: string; name: string; size: number; duration: number; mime: string; uploadId: string }) {
    this.run("INSERT INTO videos (id, room_id, name, size, duration, mime, upload_id) VALUES (?,?,?,?,?,?,?)", v.id, v.roomId, v.name, v.size, v.duration, v.mime, v.uploadId);
  }
  setReceived = (id: string, received: number) => this.run("UPDATE videos SET received = ? WHERE id = ?", received, id);
  finishVideo = (id: string) => this.run("UPDATE videos SET ready = 1, received = size WHERE id = ?", id);
  setSubtitles = (videoId: string, id: string, name: string) => this.run("UPDATE videos SET subs_id = ?, subs_name = ? WHERE id = ?", id, name, videoId);
  deleteVideo = (id: string) => this.run("DELETE FROM videos WHERE id = ?", id);

  videos = () => this.all<VideoRow>("SELECT * FROM videos");

  // The whole content, for hosts that don't keep their disk
  dump = (): Snapshot => ({ rooms: this.all("SELECT * FROM rooms"), members: this.all("SELECT * FROM members"), videos: this.videos(), chat: this.all("SELECT * FROM chat") });
  load({ rooms, members, videos, chat }: Snapshot) {
    const fill = (table: string, rows: object[]) => {
      for (const row of rows) {
        const names = Object.keys(row).filter((n) => /^[a-z_]+$/.test(n));
        this.db.prepare(`INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`).run(...(Object.values(row) as (string | number | null)[]));
      }
    };
    fill("rooms", rooms);
    fill("members", members);
    fill("videos", videos);
    fill("chat", chat ?? []);
  }
}
