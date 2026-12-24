/** Types and constants shared by the server and the web app. Nothing secret belongs here. */

export const MAX_MEMBERS = 10;
export const MAX_NAME_LENGTH = 30;
export const MAX_CHAT_LENGTH = 500;
/** How many messages a room remembers. */
export const CHAT_KEPT = 200;
/** Size of one upload piece. Tunnels and proxies often reject request bodies near 100 MB. */
export const CHUNK_BYTES = 8 * 1024 * 1024;
/** How much of the start of a file is enough to recognise its type. */
export const HEAD_BYTES = 64;
export const MAX_TITLE_LENGTH = 60;
export const MIN_PASSWORD_LENGTH = 8;
/** Letters, digits, dots and underscores, starting with a letter or digit. */
export const USERNAME = /^[a-z0-9][a-z0-9_.]{2,19}$/;
export const ROOM_HOURS = [3, 6, 12, 24];

export interface AccountView {
  username: string;
  name: string;
  /** The person who runs this site: they make invite codes. */
  owner: boolean;
}
export interface RoomSummary {
  id: string;
  title: string;
  hostName: string;
  yours: boolean;
  expiresAt: number;
  people: number;
  online: number;
  film: string | null;
}
export interface Me {
  account: AccountView;
  rooms: RoomSummary[];
  roomLimit: number | null;
  maxRoomHours: number;
}
export interface AdminView {
  codes: { code: string; usesLeft: number; used: number; createdAt: number }[];
  accounts: { username: string; name: string; owner: boolean; createdAt: number; rooms: number }[];
}

export interface Playback {
  playing: boolean;
  /** Position in seconds at the moment `at`. */
  position: number;
  /** Server clock (ms) at which `position` is true. Slightly in the future just after play or seek. */
  at: number;
}

export interface Member {
  id: string;
  name: string;
  online: boolean;
  inVoice: boolean;
  muted: boolean;
  buffering: boolean;
}

export interface VideoInfo {
  id: string;
  name: string;
  size: number;
  received: number;
  duration: number;
  ready: boolean;
  subtitles: { id: string; name: string } | null;
}

export interface RoomView {
  id: string;
  title: string;
  you: string;
  hostId: string;
  /** The one member, besides the host, who may control playback. */
  delegateId: string | null;
  expiresAt: number;
  members: Member[];
  video: VideoInfo | null;
  playback: Playback;
  /** Only ever sent to the host. */
  inviteKey?: string;
  /** The address guests should use, if the server knows it. Only sent to the host. */
  publicUrl?: string;
  /** People the host added by username. Only sent to the host. */
  guests?: { username: string; name: string }[];
}

export interface ChatMessage {
  id: number;
  memberId: string;
  /** Kept with the message, because the person may have left since. */
  name: string;
  text: string;
  at: number;
}

export interface Signal {
  description?: { type: "offer" | "answer"; sdp: string };
  candidate?: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null };
  /** Sent by the answering side to ask the offering side for an ICE restart. */
  restart?: true;
}

/** What the server reports for the setup check. The browser then tests the links from its own network. */
export interface SetupReport {
  storage: { online: boolean; ok: boolean; text: string };
  links: { put: string; get: string; remove: string } | null;
  relay: { ok: boolean; text: string };
  iceServers: { urls: string | string[]; username?: string; credential?: string }[];
}

export type ClientMessage =
  | { t: "ping"; sent: number }
  | { t: "play" }
  | { t: "pause" }
  | { t: "seek"; position: number }
  /** Forward or back from wherever the film is now, so that quick taps add up. */
  | { t: "skip"; seconds: number }
  | { t: "delegate"; memberId: string | null }
  | { t: "remove"; memberId: string }
  | { t: "status"; inVoice: boolean; muted: boolean; buffering: boolean }
  | { t: "chat"; text: string }
  | { t: "signal"; to: string; signal: Signal };

export type ServerMessage =
  | { t: "pong"; sent: number; now: number }
  | { t: "room"; room: RoomView }
  /** All remembered messages after connecting, then each new one by itself. */
  | { t: "chat"; messages: ChatMessage[] }
  | { t: "signal"; from: string; signal: Signal }
  | { t: "error"; message: string };

/** WebSocket close codes that mean "do not reconnect". */
export const CLOSE = { replaced: 4001, removed: 4003, ended: 4004 } as const;

/** Where the video should be right now, by the server clock. */
export function positionAt(p: Playback, now: number, duration: number): number {
  const elapsed = p.playing ? Math.max(0, now - p.at) / 1000 : 0;
  const position = p.position + elapsed;
  return duration > 0 ? Math.min(position, duration) : position;
}
