import { CLOSE, type ChatMessage, type ClientMessage, type RoomView, type ServerMessage, type Signal } from "../../shared/protocol.ts";
import { api, ApiError } from "./api.ts";

interface Handlers {
  onRoom(room: RoomView): void;
  /** `fresh` is false for the messages remembered from before this connection. */
  onChat(messages: ChatMessage[], fresh: boolean): void;
  onSignal(from: string, signal: Signal): void;
  onError(message: string): void;
  onConnected(connected: boolean): void;
  /** The connection is over for good. */
  onOver(why: string): void;
}

const OVER: Record<number, string> = {
  [CLOSE.replaced]: "You opened this room in another tab, so it moved there.",
  [CLOSE.removed]: "You are no longer in this room.",
  [CLOSE.ended]: "This room has ended and its video was deleted.",
};

/** The live link to the server. Reconnects by itself and keeps an estimate of the server's clock. */
export class RoomConnection {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempts = 0;
  private timers: number[] = [];
  private samples: { offset: number; trip: number }[] = [];
  private roomId: string;
  private on: Handlers;

  constructor(roomId: string, handlers: Handlers) {
    this.roomId = roomId;
    this.on = handlers;
    this.open();
  }

  /** The server's clock now, in ms. Follows the quickest reply of the last ten minutes, which has the least delay in it.
   * A long memory matters on mobile data: a clock that keeps moving would keep adjusting the film. */
  serverNow() {
    const best = this.samples.reduce<{ offset: number; trip: number } | null>((a, b) => (!a || b.trip < a.trip ? b : a), null);
    return best ? performance.now() + best.offset : Date.now();
  }

  /** False if there is no connection right now. */
  send(message: ClientMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  close() {
    this.stopped = true;
    this.timers.forEach(clearTimeout);
    this.ws?.close();
  }

  private open() {
    const url = new URL(`/api/rooms/${this.roomId}/ws`, location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    this.ws = ws;
    this.timers.forEach(clearTimeout);
    this.timers = [];
    this.samples = [];
    let remembered = false;
    const ping = () => void this.send({ t: "ping", sent: performance.now() });

    ws.onopen = () => {
      this.attempts = 0;
      this.on.onConnected(true);
      for (const delay of [0, 150, 400, 800, 1500]) this.timers.push(window.setTimeout(ping, delay));
      this.timers.push(window.setInterval(ping, 10_000));
    };
    ws.onmessage = (event) => {
      const m = JSON.parse(event.data as string) as ServerMessage;
      if (m.t === "pong") {
        const received = performance.now();
        const trip = received - m.sent;
        this.samples = [...this.samples.slice(-59), { trip, offset: m.now + trip / 2 - received }];
      } else if (m.t === "room") this.on.onRoom(m.room);
      else if (m.t === "chat") {
        this.on.onChat(m.messages, remembered);
        remembered = true;
      } else if (m.t === "signal") this.on.onSignal(m.from, m.signal);
      else this.on.onError(m.message);
    };
    ws.onclose = (event) => {
      if (this.stopped) return;
      this.on.onConnected(false);
      const over = OVER[event.code];
      if (over) return this.finish(over);
      const wait = Math.min(8_000, 400 * 2 ** this.attempts++);
      this.timers.push(window.setTimeout(() => void this.retry(), wait));
    };
  }

  /** A refused WebSocket gives no reason, so ask over plain HTTP whether this person still belongs here. */
  private async retry() {
    try {
      await api("GET", `/rooms/${this.roomId}/me`);
    } catch (error) {
      if (this.stopped) return;
      if (error instanceof ApiError && error.status === 404) return this.finish(OVER[CLOSE.ended]!);
      if (error instanceof ApiError && error.status === 401) return this.finish(OVER[CLOSE.removed]!);
    }
    if (!this.stopped) this.open();
  }

  private finish(why: string) {
    this.close();
    this.on.onOver(why);
  }
}
