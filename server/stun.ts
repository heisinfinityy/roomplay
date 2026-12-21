import { createHash, createHmac, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { connect as connectTcp } from "node:net";
import { connect as connectTls } from "node:tls";

/** Just enough STUN and TURN (RFC 8489, RFC 8656) to check that voice servers answer and accept a login. */

const COOKIE = 0x2112a442;
const TYPE = { binding: 0x0001, allocate: 0x0003, refresh: 0x0004, success: 0x0100 } as const;
const ATTR = { username: 0x0006, integrity: 0x0008, error: 0x0009, lifetime: 0x000d, realm: 0x0014, nonce: 0x0015, transport: 0x0019, xorAddress: 0x0020 } as const;

type Attributes = [number, Buffer][];

function build(type: number, attributes: Attributes, key?: Buffer): Buffer {
  const parts = attributes.map(([id, value]) => {
    const head = Buffer.alloc(4);
    head.writeUInt16BE(id, 0);
    head.writeUInt16BE(value.length, 2);
    return Buffer.concat([head, value, Buffer.alloc((4 - (value.length % 4)) % 4)]);
  });
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(20);
  header.writeUInt16BE(type, 0);
  header.writeUInt16BE(body.length + (key ? 24 : 0), 2);
  header.writeUInt32BE(COOKIE, 4);
  randomBytes(12).copy(header, 8);
  const message = Buffer.concat([header, body]);
  if (!key) return message;
  const signature = Buffer.from([0, ATTR.integrity, 0, 20]);
  return Buffer.concat([message, signature, createHmac("sha1", key).update(message).digest()]);
}

function parse(message: Buffer) {
  const attributes = new Map<number, Buffer>();
  const end = Math.min(message.length, 20 + message.readUInt16BE(2));
  for (let at = 20; at + 4 <= end; ) {
    const length = message.readUInt16BE(at + 2);
    attributes.set(message.readUInt16BE(at), message.subarray(at + 4, at + 4 + length));
    at += 4 + length + ((4 - (length % 4)) % 4);
  }
  return { type: message.readUInt16BE(0), id: message.toString("hex", 8, 20), attributes };
}

export function parseIceUrl(url: string) {
  const match = /^(stuns?|turns?):([^:?]+)(?::(\d+))?(?:\?transport=(udp|tcp))?$/i.exec(url);
  if (!match) throw new Error(`"${url}" is not a voice server address`);
  const scheme = match[1]!.toLowerCase();
  const tls = scheme.endsWith("s");
  return { relay: scheme.startsWith("turn"), tls, host: match[2]!, port: Number(match[3] ?? (tls ? 5349 : 3478)), tcp: tls || match[4]?.toLowerCase() === "tcp" };
}

interface Wire {
  ask(message: Buffer): Promise<ReturnType<typeof parse>>;
  close(): void;
}
const REPLY_MS = 5_000;

/** Matches replies to questions by transaction id. */
function wire(send: (message: Buffer) => void, close: () => void, resendMs?: number) {
  const waiting = new Map<string, (message: Buffer) => void>();
  return {
    receive(message: Buffer) {
      if (message.length >= 20 && message.readUInt32BE(4) === COOKIE) waiting.get(message.toString("hex", 8, 20))?.(message);
    },
    api: {
      close,
      ask: (message: Buffer) =>
        new Promise<ReturnType<typeof parse>>((resolve, reject) => {
          const id = message.toString("hex", 8, 20);
          const again = resendMs ? setInterval(() => send(message), resendMs) : undefined;
          const done = () => {
            clearInterval(again);
            clearTimeout(timer);
            waiting.delete(id);
          };
          const timer = setTimeout(() => { done(); reject(new Error("no answer")); }, REPLY_MS);
          waiting.set(id, (reply) => { done(); resolve(parse(reply)); });
          send(message);
        }),
    } satisfies Wire,
  };
}

async function openUdp(host: string, port: number): Promise<Wire> {
  const { address } = await lookup(host, { family: 4 });
  const socket = createSocket("udp4");
  const w = wire((m) => socket.send(m, port, address, () => {}), () => socket.close(), 700);
  socket.on("message", w.receive);
  socket.on("error", () => {});
  return w.api;
}

async function openTcp(host: string, port: number, tls: boolean): Promise<Wire> {
  const socket = tls ? connectTls({ host, port, servername: host }) : connectTcp({ host, port });
  await new Promise<void>((resolve, reject) => {
    socket.setTimeout(REPLY_MS, () => { socket.destroy(); reject(new Error("no answer")); });
    socket.once(tls ? "secureConnect" : "connect", () => { socket.setTimeout(0); resolve(); });
    socket.once("error", reject);
  });
  socket.on("error", () => {});
  const w = wire((m) => socket.write(m), () => socket.destroy());
  let pending = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 20 && pending.length >= 20 + pending.readUInt16BE(2)) {
      const size = 20 + pending.readUInt16BE(2);
      w.receive(pending.subarray(0, size));
      pending = pending.subarray(size);
    }
  });
  return w.api;
}

/**
 * Asks several STUN servers, from one socket, which public port they see.
 * The same port each time means others can usually reach this computer directly. A new port for each server means they usually can't.
 */
export async function askStun(urls: string[]): Promise<{ answered: string[]; ports: number[] }> {
  const socket = createSocket("udp4");
  socket.on("error", () => {});
  const answered: string[] = [];
  const ports: number[] = [];
  const target = { address: "", port: 0 };
  const w = wire((m) => socket.send(m, target.port, target.address, () => {}), () => socket.close(), 700);
  socket.on("message", w.receive);
  try {
    for (const url of urls) {
      const { host, port } = parseIceUrl(url);
      try {
        target.address = (await lookup(host, { family: 4 })).address;
        target.port = port;
        const mapped = (await w.api.ask(build(TYPE.binding, []))).attributes.get(ATTR.xorAddress);
        answered.push(host);
        if (mapped) ports.push(mapped.readUInt16BE(2) ^ (COOKIE >>> 16));
      } catch {
        // This one didn't answer. Another may.
      }
    }
  } finally {
    w.api.close();
  }
  return { answered, ports };
}

/** Logs in to a relay and reserves a place on it, as a browser would, then gives the place back. */
export async function askRelay(url: string, username: string, credential: string): Promise<void> {
  const { host, port, tcp, tls } = parseIceUrl(url);
  const line = tcp ? await openTcp(host, port, tls) : await openUdp(host, port);
  try {
    const transport: [number, Buffer] = [ATTR.transport, Buffer.from([17, 0, 0, 0])];
    const challenge = await line.ask(build(TYPE.allocate, [transport]));
    const realm = challenge.attributes.get(ATTR.realm);
    const nonce = challenge.attributes.get(ATTR.nonce);
    if (!realm || !nonce) throw new Error("this is not a relay with a login");
    const key = createHash("md5").update(`${username}:${realm}:${credential}`).digest();
    const login: Attributes = [[ATTR.username, Buffer.from(username)], [ATTR.realm, realm], [ATTR.nonce, nonce]];
    const answer = await line.ask(build(TYPE.allocate, [transport, ...login], key));
    if (answer.type !== (TYPE.allocate | TYPE.success)) {
      const code = answer.attributes.get(ATTR.error);
      const number = code && code.length >= 4 ? code[2]! * 100 + code[3]! : 0;
      throw new Error(number === 401 ? "the username or password is wrong" : `refused with code ${number || "unknown"}`);
    }
    await line.ask(build(TYPE.refresh, [[ATTR.lifetime, Buffer.alloc(4)], ...login], key)).catch(() => {});
  } finally {
    line.close();
  }
}
