import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CHAT_KEPT, type ChatMessage } from "../shared/protocol.ts";

export interface RoomRow {
  id: string;
  /** Empty for rooms opened before accounts existed. */
  owner_id: string;
  title: string;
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
  /** Empty for someone who came in with a link and no account. */
  account_id: string;
}
export interface AccountRow {
  id: string;
  /** Lower case, so that "Ada" and "ada" are the same person. */
  username: string;
  name: string;
  password_hash: string;
  recovery_hash: string;
  owner: number;
  created_at: number;
}
export interface CodeRow {
  code: string;
  uses_left: number;
  used: number;
  created_at: number;
}
/** A room as its owner or a guest sees it in their list. */
export interface RoomListRow {
  id: string;
  title: string;
  owner_id: string;
  host_id: string;
  expires_at: number;
  people: number;
  film: string | null;
  host_name: string | null;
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
  /** Missing in copies saved before version 0.7. */
  accounts?: AccountRow[];
  sessions?: object[];
  codes?: CodeRow[];
  guests?: object[];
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
CREATE INDEX IF NOT EXISTS chat_by_room ON chat(room_id);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL,
  recovery_hash TEXT NOT NULL, owner INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS sessions_by_account ON sessions(account_id);
CREATE TABLE IF NOT EXISTS codes (
  code TEXT PRIMARY KEY, uses_left INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS guests (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (room_id, account_id)
) STRICT;`;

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
    const columns = { videos: ["upload_id", "subs_id", "subs_name"], rooms: ["owner_id", "title"], members: ["account_id"] };
    for (const [table, names] of Object.entries(columns)) {
      const present = this.all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
      for (const name of names) if (!present.includes(name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
    }
  }
  /** Several changes that must happen together, or not at all. */
  together<T>(work: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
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
  addRoom(id: string, ownerId: string, title: string, inviteKey: string, hostId: string, expiresAt: number, now: number) {
    this.run("INSERT INTO rooms (id, owner_id, title, invite_key, host_id, expires_at, position_at) VALUES (?,?,?,?,?,?,?)", id, ownerId, title, inviteKey, hostId, expiresAt, now);
  }
  countOwnedRooms = (accountId: string, now: number) =>
    this.get<{ n: number }>("SELECT COUNT(*) AS n FROM rooms WHERE owner_id = ? AND expires_at > ?", accountId, now)!.n;
  ownedRooms = (accountId: string) => this.all<RoomRow>("SELECT * FROM rooms WHERE owner_id = ?", accountId);
  /** Open rooms that an account owns, was invited to by name, or has a seat in. */
  roomsOf = (accountId: string, now: number) =>
    this.all<RoomListRow>(
      `SELECT r.id, r.title, r.owner_id, r.host_id, r.expires_at,
        (SELECT COUNT(*) FROM members m WHERE m.room_id = r.id) AS people,
        (SELECT name FROM videos v WHERE v.room_id = r.id) AS film,
        (SELECT name FROM members m WHERE m.id = r.host_id) AS host_name
      FROM rooms r WHERE r.expires_at > ? AND (r.owner_id = ?
        OR r.id IN (SELECT room_id FROM guests WHERE account_id = ?) OR r.id IN (SELECT room_id FROM members WHERE account_id = ?))
      ORDER BY r.expires_at`, now, accountId, accountId, accountId);
  deleteRoom = (id: string) => this.run("DELETE FROM rooms WHERE id = ?", id);
  setInviteKey = (id: string, key: string) => this.run("UPDATE rooms SET invite_key = ? WHERE id = ?", key, id);
  setDelegate = (id: string, memberId: string | null) => this.run("UPDATE rooms SET delegate_id = ? WHERE id = ?", memberId, id);
  setPlayback(id: string, playing: boolean, position: number, at: number) {
    this.run("UPDATE rooms SET playing = ?, position = ?, position_at = ? WHERE id = ?", playing ? 1 : 0, position, at, id);
  }

  // Members
  member = (roomId: string, id: string) => this.get<MemberRow>("SELECT * FROM members WHERE room_id = ? AND id = ?", roomId, id);
  members = (roomId: string) => this.all<MemberRow>("SELECT * FROM members WHERE room_id = ? ORDER BY rowid", roomId);
  addMember(id: string, roomId: string, name: string, secretHash: string, now: number, accountId = "") {
    this.run("INSERT INTO members (id, room_id, name, secret_hash, last_seen, account_id) VALUES (?,?,?,?,?,?)", id, roomId, name, secretHash, now, accountId);
  }
  memberOfAccount = (roomId: string, accountId: string) => this.get<MemberRow>("SELECT * FROM members WHERE room_id = ? AND account_id = ?", roomId, accountId);
  membersOfAccount = (accountId: string) => this.all<MemberRow>("SELECT * FROM members WHERE account_id = ?", accountId);
  setMemberSecret = (id: string, secretHash: string) => this.run("UPDATE members SET secret_hash = ? WHERE id = ?", secretHash, id);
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

  // Accounts
  account = (id: string) => this.get<AccountRow>("SELECT * FROM accounts WHERE id = ?", id);
  accountByName = (username: string) => this.get<AccountRow>("SELECT * FROM accounts WHERE username = ?", username);
  accounts = () => this.all<AccountRow>("SELECT * FROM accounts ORDER BY created_at");
  addAccount(a: Omit<AccountRow, "owner"> & { owner: boolean }) {
    this.run("INSERT INTO accounts (id, username, name, password_hash, recovery_hash, owner, created_at) VALUES (?,?,?,?,?,?,?)",
      a.id, a.username, a.name, a.password_hash, a.recovery_hash, a.owner ? 1 : 0, a.created_at);
  }
  setAccountName = (id: string, name: string) => this.run("UPDATE accounts SET name = ? WHERE id = ?", name, id);
  setPassword = (id: string, passwordHash: string) => this.run("UPDATE accounts SET password_hash = ? WHERE id = ?", passwordHash, id);
  setRecovery = (id: string, recoveryHash: string) => this.run("UPDATE accounts SET recovery_hash = ? WHERE id = ?", recoveryHash, id);
  deleteAccount = (id: string) => this.run("DELETE FROM accounts WHERE id = ?", id);

  // Sessions: only a hash of each sign-in token is kept.
  session = (id: string, now: number) => this.get<{ account_id: string; expires_at: number }>("SELECT account_id, expires_at FROM sessions WHERE id = ? AND expires_at > ?", id, now);
  addSession = (id: string, accountId: string, expiresAt: number) => this.run("INSERT INTO sessions (id, account_id, expires_at) VALUES (?,?,?)", id, accountId, expiresAt);
  extendSession = (id: string, expiresAt: number) => this.run("UPDATE sessions SET expires_at = ? WHERE id = ?", expiresAt, id);
  deleteSession = (id: string) => this.run("DELETE FROM sessions WHERE id = ?", id);
  deleteOtherSessions = (accountId: string, keep: string) => this.run("DELETE FROM sessions WHERE account_id = ? AND id <> ?", accountId, keep);
  deleteExpiredSessions(now: number) {
    if (this.get<{ n: number }>("SELECT COUNT(*) AS n FROM sessions WHERE expires_at <= ?", now)!.n) this.run("DELETE FROM sessions WHERE expires_at <= ?", now);
  }

  // Invite codes for signing up
  codes = () => this.all<CodeRow>("SELECT * FROM codes ORDER BY created_at DESC");
  code = (code: string) => this.get<CodeRow>("SELECT * FROM codes WHERE code = ?", code);
  addCode = (code: string, uses: number, now: number) => this.run("INSERT INTO codes (code, uses_left, created_at) VALUES (?,?,?)", code, uses, now);
  useCode = (code: string) => this.run("UPDATE codes SET uses_left = uses_left - 1, used = used + 1 WHERE code = ?", code);
  deleteCode = (code: string) => this.run("DELETE FROM codes WHERE code = ?", code);

  // People invited to a room by username
  guests = (roomId: string) =>
    this.all<{ username: string; name: string; account_id: string }>("SELECT a.username, a.name, g.account_id FROM guests g JOIN accounts a ON a.id = g.account_id WHERE g.room_id = ? ORDER BY a.username", roomId);
  isGuest = (roomId: string, accountId: string) => !!this.get("SELECT 1 FROM guests WHERE room_id = ? AND account_id = ?", roomId, accountId);
  addGuest = (roomId: string, accountId: string) => this.run("INSERT OR IGNORE INTO guests (room_id, account_id) VALUES (?,?)", roomId, accountId);
  deleteGuest = (roomId: string, accountId: string) => this.run("DELETE FROM guests WHERE room_id = ? AND account_id = ?", roomId, accountId);

  // The whole content, for hosts that don't keep their disk
  dump = (): Snapshot => ({
    accounts: this.accounts(), sessions: this.all("SELECT * FROM sessions"), codes: this.codes(),
    rooms: this.all("SELECT * FROM rooms"), members: this.all("SELECT * FROM members"), videos: this.videos(), chat: this.all("SELECT * FROM chat"),
    guests: this.all("SELECT * FROM guests"),
  });
  load({ rooms, members, videos, chat, accounts, sessions, codes, guests }: Snapshot) {
    const fill = (table: string, rows: object[]) => {
      for (const row of rows) {
        const names = Object.keys(row).filter((n) => /^[a-z_]+$/.test(n));
        this.db.prepare(`INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`).run(...(Object.values(row) as (string | number | null)[]));
      }
    };
    fill("accounts", accounts ?? []);
    fill("sessions", sessions ?? []);
    fill("codes", codes ?? []);
    fill("rooms", rooms);
    fill("members", members);
    fill("videos", videos);
    fill("chat", chat ?? []);
    fill("guests", guests ?? []);
  }
}
