import type { ServerResponse } from "node:http";
import type { WebSocket } from "ws";
import { CLOSE, MAX_MEMBERS, MAX_TITLE_LENGTH, positionAt, type Playback, type RoomSummary, type RoomView, type ServerMessage } from "../shared/protocol.ts";
import type { Config } from "./config.ts";
import { Problem } from "./problem.ts";
import { hash, newToken, sameSecret } from "./security.ts";
import type { VideoStorage } from "./storage.ts";
import type { AccountRow, MemberRow, RoomRow, Store } from "./store.ts";

interface Connection {
  socket: WebSocket;
  inVoice: boolean;
  muted: boolean;
  buffering: boolean;
}

/** Everyone starts together a moment after "play", so the message has time to reach each person. */
const START_DELAY_MS = 350;
/** When a room is full, someone gone for this long gives up their seat to a newcomer. */
const ABSENT_MS = 5 * 60_000;

/** All room rules: who may do what, who gets in, and what everyone is told. */
export class Rooms {
  private connections = new Map<string, Map<string, Connection>>();
  /** Video downloads in progress per member, so that access can be cut at once. */
  private streams = new Map<string, Set<ServerResponse>>();
  readonly store: Store;
  readonly storage: VideoStorage;
  private config: Config;

  constructor(store: Store, storage: VideoStorage, config: Config) {
    this.store = store;
    this.storage = storage;
    this.config = config;
  }

  private now = () => this.config.now();

  // ---- Looking up and checking permission ----

  room(id: string): RoomRow {
    const room = this.store.room(id);
    if (!room || room.expires_at <= this.now()) throw new Problem(404, "This room has ended or never existed.");
    return room;
  }

  /** Finds the member that a "memberId.secret" cookie proves. */
  authenticate(roomId: string, cookie: string | undefined): MemberRow {
    const room = this.room(roomId);
    const [memberId, secret] = (cookie ?? "").split(".");
    const member = memberId && secret ? this.store.member(room.id, memberId) : undefined;
    if (!member || !sameSecret(member.secret_hash, hash(secret!))) throw new Problem(401, "Open your invite link to join this room.");
    return member;
  }

  isHost = (room: RoomRow, memberId: string) => room.host_id === memberId;
  mayControl = (room: RoomRow, memberId: string) => this.isHost(room, memberId) || room.delegate_id === memberId;

  requireHost(room: RoomRow, memberId: string) {
    if (!this.isHost(room, memberId)) throw new Problem(403, "Only the host can do that.");
  }
  requireControl(room: RoomRow, memberId: string) {
    if (!this.mayControl(room, memberId)) throw new Problem(403, "Only the host, or the person they chose, can do that.");
  }

  // ---- Getting in and out ----

  private addMember(roomId: string, id: string, name: string, accountId = "") {
    const secret = newToken(32);
    this.store.addMember(id, roomId, name, hash(secret), this.now(), accountId);
    return `${id}.${secret}`;
  }

  create(owner: AccountRow, title: string, hours: number) {
    const roomId = newToken(9);
    const hostId = newToken(9);
    const now = this.now();
    const limit = this.config.roomsPerAccount;
    if (!owner.owner && this.store.countOwnedRooms(owner.id, now) >= limit) {
      throw new Problem(409, `You can have ${limit} rooms open at a time. End one first.`);
    }
    const name = [...title].slice(0, MAX_TITLE_LENGTH).join("") || `${owner.name}’s room`;
    this.store.addRoom(roomId, owner.id, name, newToken(16), hostId, now + Math.round(hours * 3_600_000), now);
    return { roomId, cookie: this.addMember(roomId, hostId, owner.name, owner.id) };
  }

  join(roomId: string, inviteKey: string, name: string, account: AccountRow | null) {
    const room = this.room(roomId);
    if (!sameSecret(room.invite_key, inviteKey)) throw new Problem(403, "This invite link is no longer valid. Ask the host for a new one.");
    // Someone signed in who already has a seat gets it back, on this device too.
    if (account && this.store.memberOfAccount(roomId, account.id)) return this.enter(roomId, account);
    return this.takeSeat(room, name, account?.id ?? "");
  }

  /** Signed in, people come in without a link: to their own rooms, rooms they were added to by name, and seats they already have. */
  enter(roomId: string, account: AccountRow) {
    const room = this.room(roomId);
    const seat = this.store.memberOfAccount(roomId, account.id);
    if (seat) {
      // The new secret signs out this seat on other devices, the same as opening it in another tab.
      const secret = newToken(32);
      this.store.setMemberSecret(seat.id, hash(secret));
      return `${seat.id}.${secret}`;
    }
    if (!this.store.isGuest(roomId, account.id)) throw new Problem(403, "You aren't invited to this room. Ask the host to add your username, or to send you the invite link.");
    return this.takeSeat(room, account.name, account.id);
  }

  private takeSeat(room: RoomRow, name: string, accountId: string) {
    const roomId = room.id;
    // No await between counting and adding, so two people cannot take the last seat.
    const members = this.store.members(roomId);
    if (members.length >= MAX_MEMBERS) {
      const online = this.connections.get(roomId);
      const absent = members
        .filter((m) => m.id !== room.host_id && !online?.has(m.id) && this.now() - m.last_seen > ABSENT_MS)
        .sort((a, b) => a.last_seen - b.last_seen)[0];
      if (!absent) throw new Problem(409, `This room is full. It holds ${MAX_MEMBERS} people.`);
      this.dropMember(room, absent.id);
    }
    const cookie = this.addMember(roomId, newToken(9), name, accountId);
    this.broadcast(roomId);
    return cookie;
  }

  /** Adds someone by username: the room shows up in their list, and they can come in without the link. */
  invite(room: RoomRow, byId: string, account: AccountRow) {
    this.requireHost(room, byId);
    if (account.id === room.owner_id) throw new Problem(409, "That's you.");
    this.store.addGuest(room.id, account.id);
    this.broadcast(room.id);
  }
  uninvite(room: RoomRow, byId: string, account: AccountRow) {
    this.requireHost(room, byId);
    this.store.deleteGuest(room.id, account.id);
    this.broadcast(room.id);
  }

  /** The rooms in someone's list, newest closing last. */
  listFor(account: AccountRow): RoomSummary[] {
    return this.store.roomsOf(account.id, this.now()).map((r) => ({
      id: r.id,
      title: r.title || "Room",
      hostName: r.host_name ?? "",
      yours: r.owner_id === account.id,
      expiresAt: r.expires_at,
      people: r.people,
      online: this.connections.get(r.id)?.size ?? 0,
      film: r.film,
    }));
  }

  /** Closes everything an account had, before it is deleted. */
  async forget(account: AccountRow) {
    for (const room of this.store.ownedRooms(account.id)) await this.end(room.id);
    for (const seat of this.store.membersOfAccount(account.id)) {
      const room = this.store.room(seat.room_id);
      if (room && room.host_id !== seat.id) {
        this.dropMember(room, seat.id);
        this.broadcast(room.id);
      }
    }
  }

  private dropMember(room: RoomRow, memberId: string) {
    // Someone who leaves or is removed must not come straight back in by username.
    const accountId = this.store.member(room.id, memberId)?.account_id;
    if (accountId) this.store.deleteGuest(room.id, accountId);
    this.cutStreams(memberId);
    this.store.deleteMember(memberId);
    if (room.delegate_id === memberId) this.store.setDelegate(room.id, null);
    this.connections.get(room.id)?.get(memberId)?.socket.close(CLOSE.removed);
    this.connections.get(room.id)?.delete(memberId);
  }

  leave(room: RoomRow, memberId: string) {
    if (this.isHost(room, memberId)) throw new Problem(409, "The host can end the room instead of leaving it.");
    this.dropMember(room, memberId);
    this.broadcast(room.id);
  }

  remove(room: RoomRow, byId: string, memberId: string) {
    this.requireHost(room, byId);
    if (memberId === byId) throw new Problem(409, "The host can't be removed.");
    if (!this.store.member(room.id, memberId)) throw new Problem(404, "That person already left.");
    this.dropMember(room, memberId);
    // The removed person still knows the old link, so it stops working.
    this.store.setInviteKey(room.id, newToken(16));
    this.broadcast(room.id);
  }

  setDelegate(room: RoomRow, byId: string, memberId: string | null) {
    this.requireHost(room, byId);
    if (memberId === room.host_id) memberId = null;
    if (memberId && !this.store.member(room.id, memberId)) throw new Problem(404, "That person is not in the room.");
    this.store.setDelegate(room.id, memberId);
    this.broadcast(room.id);
  }

  async end(roomId: string) {
    await this.deleteVideo(roomId);
    const open = this.connections.get(roomId);
    this.connections.delete(roomId);
    this.store.deleteRoom(roomId);
    for (const { socket } of open?.values() ?? []) socket.close(CLOSE.ended);
  }

  /** True while anyone is watching a film. */
  isPlaying = () => [...this.connections.keys()].some((id) => this.store.room(id)?.playing === 1);

  /** Ends expired rooms and deletes leftover films. */
  async sweep() {
    for (const room of this.store.expiredRooms(this.now())) await this.end(room.id);
    await this.storage.sweep(this.store.videos());
  }

  // ---- Playback ----

  private playback = (room: RoomRow): Playback => ({ playing: room.playing === 1, position: room.position, at: room.position_at });

  control(room: RoomRow, byId: string, action: "play" | "pause" | "seek" | "skip", seconds = 0) {
    this.requireControl(room, byId);
    const video = this.store.video(room.id);
    if (!video?.ready) throw new Problem(409, "There is no video to play yet.");
    const now = this.now();
    const current = positionAt(this.playback(room), now, video.duration);
    if (action === "pause") {
      this.store.setPlayback(room.id, false, current, now);
    } else if (action === "play") {
      if (room.playing && current < video.duration) return;
      this.store.setPlayback(room.id, true, current >= video.duration - 0.5 ? 0 : current, now + START_DELAY_MS);
    } else {
      const position = Math.min(Math.max(0, action === "skip" ? current + seconds : seconds), video.duration);
      this.store.setPlayback(room.id, room.playing === 1, position, now + (room.playing ? START_DELAY_MS : 0));
    }
    this.broadcast(room.id);
  }

  // ---- Video ----

  async deleteVideo(roomId: string) {
    const video = this.store.video(roomId);
    if (!video) return;
    this.store.deleteVideo(video.id);
    this.store.setPlayback(roomId, false, 0, this.now());
    for (const member of this.store.members(roomId)) this.cutStreams(member.id);
    await this.storage.remove(video);
    if (video.subs_id) await this.storage.removeSubtitles(video.subs_id);
  }

  /** Puts new subtitles on the current video, or takes them off with null. */
  async setSubtitles(room: RoomRow, subtitles: { name: string; vtt: string } | null) {
    const before = this.store.video(room.id);
    if (!before) throw new Problem(409, "Upload the video first, then its subtitles.");
    const id = subtitles ? newToken(9) : "";
    if (subtitles) await this.storage.saveSubtitles(id, subtitles.vtt);
    // The video may have been replaced while the file was being saved.
    const now = this.store.video(room.id);
    if (now?.id !== before.id) {
      if (id) await this.storage.removeSubtitles(id);
      throw new Problem(409, "The video changed. Add the subtitles again.");
    }
    this.store.setSubtitles(now.id, id, subtitles?.name ?? "");
    this.broadcast(room.id);
    if (now.subs_id) await this.storage.removeSubtitles(now.subs_id);
  }

  trackStream(memberId: string, res: ServerResponse) {
    const set = this.streams.get(memberId) ?? new Set();
    this.streams.set(memberId, set.add(res));
    res.once("close", () => {
      set.delete(res);
      if (!set.size && this.streams.get(memberId) === set) this.streams.delete(memberId);
    });
  }
  private cutStreams(memberId: string) {
    for (const res of this.streams.get(memberId) ?? []) res.destroy();
  }

  // ---- Live connections ----

  connect(roomId: string, memberId: string, socket: WebSocket) {
    const open = this.connections.get(roomId) ?? new Map<string, Connection>();
    this.connections.set(roomId, open);
    // One connection per person: a second tab takes over from the first.
    open.get(memberId)?.socket.close(CLOSE.replaced);
    open.set(memberId, { socket, inVoice: false, muted: false, buffering: false });
    this.store.touchMember(memberId, this.now());
    this.broadcast(roomId);
    this.sendTo(roomId, memberId, { t: "chat", messages: this.store.chat(roomId) });
  }

  /** Passes a message to everyone in the room, the sender included. */
  chat(roomId: string, member: MemberRow, text: string) {
    const message = this.store.addChat(roomId, member.id, member.name, text, this.now());
    for (const id of this.connections.get(roomId)?.keys() ?? []) this.sendTo(roomId, id, { t: "chat", messages: [message] });
  }

  disconnect(roomId: string, memberId: string, socket: WebSocket) {
    const open = this.connections.get(roomId);
    if (open?.get(memberId)?.socket !== socket) return;
    open.delete(memberId);
    if (!open.size) this.connections.delete(roomId);
    this.store.touchMember(memberId, this.now());
    this.broadcast(roomId);
  }

  setStatus(roomId: string, memberId: string, status: Omit<Connection, "socket">) {
    const connection = this.connections.get(roomId)?.get(memberId);
    if (!connection) return;
    const { inVoice, muted, buffering } = status;
    if (connection.inVoice === inVoice && connection.muted === muted && connection.buffering === buffering) return;
    Object.assign(connection, { inVoice, muted, buffering });
    this.broadcast(roomId);
  }

  sendTo(roomId: string, memberId: string, message: ServerMessage) {
    const socket = this.connections.get(roomId)?.get(memberId)?.socket;
    if (socket?.readyState === socket?.OPEN) socket?.send(JSON.stringify(message));
  }

  broadcast(roomId: string) {
    const room = this.store.room(roomId);
    const open = this.connections.get(roomId);
    if (!room || !open) return;
    const video = this.store.video(roomId);
    const shared = {
      id: room.id,
      title: room.title || "Room",
      hostId: room.host_id,
      delegateId: room.delegate_id,
      expiresAt: room.expires_at,
      playback: this.playback(room),
      video: video
        ? { id: video.id, name: video.name, size: video.size, received: video.received, duration: video.duration, ready: video.ready === 1,
            subtitles: video.subs_id ? { id: video.subs_id, name: video.subs_name } : null }
        : null,
      members: this.store.members(roomId).map((m) => {
        const c = open.get(m.id);
        return { id: m.id, name: m.name, online: !!c, inVoice: !!c?.inVoice, muted: !!c?.muted, buffering: !!c?.buffering };
      }),
    };
    for (const memberId of open.keys()) {
      const view: RoomView = { ...shared, you: memberId };
      if (this.isHost(room, memberId)) {
        view.inviteKey = room.invite_key;
        view.guests = this.store.guests(room.id).map(({ username, name }) => ({ username, name }));
        if (this.config.publicUrl) view.publicUrl = this.config.publicUrl;
      }
      this.sendTo(roomId, memberId, { t: "room", room: view });
    }
  }
}
