import { positionAt } from "../shared/protocol.ts";
import type { Bucket } from "./bucket.ts";
import type { Snapshot, Store } from "./store.ts";

const KEY = "state/rooms.json";
const WAIT_MS = 3_000;
const CHAT_WAIT_MS = 30_000;
const RETRY_MS = 15_000;
/** While a film plays, its position is saved this often. */
const PLAYING_MS = 120_000;

/**
 * Free hosts erase their disk whenever they sleep or restart. This keeps a copy of all rooms in the bucket,
 * so that people come back to the same room, paused where the film was.
 */
export class Backup {
  private timer: NodeJS.Timeout | null = null;
  private due = 0;
  private saving: Promise<void> = Promise.resolve();
  private savedAt = 0;
  /** Until the old rooms are loaded, saving would replace them with nothing. */
  private restored = false;
  private store: Store;
  private bucket: Bucket;
  private now: () => number;

  constructor(store: Store, bucket: Bucket, now: () => number) {
    this.store = store;
    this.bucket = bucket;
    this.now = now;
  }

  async restore() {
    const text = await this.bucket.read(KEY);
    if (text) {
      const saved = JSON.parse(text) as Snapshot & { savedAt: number };
      for (const room of saved.rooms) {
        if (!room.playing) continue;
        const duration = saved.videos.find((v) => v.room_id === room.id)?.duration ?? 0;
        room.position = positionAt({ playing: true, position: room.position, at: room.position_at }, saved.savedAt, duration);
        room.playing = 0;
        room.position_at = this.now();
      }
      this.store.load(saved);
    }
    this.restored = true;
    this.store.onChange = (kind) => this.schedule(kind === "chat" ? CHAT_WAIT_MS : WAIT_MS);
  }

  /** Several changes close together become one save, at the earliest time any of them asked for. */
  private schedule(wait: number) {
    const due = Date.now() + wait;
    if (this.timer && this.due <= due) return;
    if (this.timer) clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => void this.save(), wait);
  }
  private save() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.saving = this.saving.then(async () => {
      const savedAt = this.now();
      try {
        await this.bucket.put(KEY, JSON.stringify({ savedAt, ...this.store.dump() }));
        this.savedAt = savedAt;
      } catch (error) {
        console.error(`Rooms were not saved, trying again: ${(error as Error).message}`);
        this.schedule(RETRY_MS);
      }
    });
    return this.saving;
  }
  keepPosition(playing: boolean) {
    if (playing && this.now() - this.savedAt > PLAYING_MS) this.schedule(0);
  }
  async close() {
    if (!this.restored) return;
    this.store.onChange = () => {};
    await this.save();
    if (this.timer) clearTimeout(this.timer);
  }
}
