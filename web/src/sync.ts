import { positionAt, type Playback } from "../../shared/protocol.ts";

/** People apart hear no difference this small, so the sound is left alone. */
const TOLERANCE = 0.2;
/** Just after play or a jump, everyone is lined up more closely: first with a tiny skip or two, then by speed. */
const START_TOLERANCE = 0.06;
const START_MS = 8_000;
const SKIP_FROM = 0.1;
const MAX_SKIPS = 3;

/**
 * Keeps one <video> at the position the server says.
 * Small drift is closed by playing 2% faster or slower. The pitch moves with it, by a third of a semitone:
 * keeping the pitch fixed instead makes browsers stretch the sound, which is heard as a hollow echo.
 * A jump is used only when someone is far off, because each jump may mean loading again.
 */
export class VideoSync {
  private playback: Playback = { playing: false, position: 0, at: 0 };
  private timer = 0;
  /** Seconds the last jump took to load. The next jump aims that far ahead. */
  private lead = 0.3;
  private startedAt = 0;
  private skips = 0;
  /** How far ahead a skip must aim to land in step. Learned from each skip, since it differs per phone. */
  private skipLead = 0.05;
  private skipped = false;
  private jump: { started: number; ahead: boolean } | null = null;
  private video: HTMLVideoElement;
  private duration: number;
  private now: () => number;
  private onBlocked: (blocked: boolean) => void;

  constructor(video: HTMLVideoElement, duration: number, now: () => number, onBlocked: (blocked: boolean) => void) {
    this.video = video;
    this.duration = duration;
    this.now = now;
    this.onBlocked = onBlocked;
    video.preservesPitch = false;
    this.timer = window.setInterval(() => this.tick(), 400);
  }

  stop() {
    clearInterval(this.timer);
  }

  update(playback: Playback) {
    const { playing, position, at } = this.playback;
    if (playback.playing === playing && playback.position === position && playback.at === at) return;
    this.playback = playback;
    this.settle();
    this.jump = null;
    const wait = playback.at - this.now();
    if (playback.playing && wait > 0) window.setTimeout(() => this.tick(), wait);
    this.tick(true);
  }

  private settle() {
    this.startedAt = performance.now();
    this.skips = 0;
    this.skipped = false;
  }

  /** Where the video should be now, in seconds. */
  target = () => positionAt(this.playback, this.now(), this.duration);

  tick(changed = false) {
    const { video, playback } = this;
    if (video.readyState < 1) return;
    // Also after a slow load: the time for lining up starts when there is something to line up.
    if (changed) this.settle();
    const target = this.target();
    const drift = video.currentTime - target;
    const atEnd = target >= this.duration - 0.05;

    if (!playback.playing || this.now() < playback.at || atEnd) {
      if (!video.paused) video.pause();
      video.playbackRate = 1;
      if (Math.abs(drift) > 0.05 && !video.seeking && !(atEnd && video.ended)) video.currentTime = target;
      return;
    }

    if (changed && Math.abs(drift) > 0.4) this.jumpTo(target);
    else if (this.jump && video.readyState >= 3 && !video.seeking) {
      if (this.jump.started) {
        this.lead = Math.min(10, Math.max(0.1, (performance.now() - this.jump.started) / 1000));
        this.jump.started = 0;
      }
      // Landed ahead on purpose: wait for the others to get here.
      if (this.jump.ahead && drift > 0.05 && drift < 12) {
        if (!video.paused) video.pause();
        if (drift < 0.45) window.setTimeout(() => this.play(), drift * 1000);
        return;
      }
      this.jump = null;
    }

    if (video.paused) this.play();
    if (video.readyState < 3 || video.seeking || this.jump) return;

    const off = Math.abs(drift);
    if (off > 3 || (off > 1 && this.isLoaded(target))) {
      this.settle();
      return this.jumpTo(target);
    }
    if (this.skipped) {
      this.skipped = false;
      this.skipLead = Math.min(0.5, Math.max(0, this.skipLead - drift));
    }
    const starting = performance.now() - this.startedAt < START_MS;
    if (starting && off > SKIP_FROM && this.skips < MAX_SKIPS && this.isLoaded(target)) {
      this.skips++;
      this.skipped = true;
      video.playbackRate = 1;
      video.currentTime = Math.min(this.duration, target + this.skipLead);
      return;
    }
    const correcting = video.playbackRate !== 1;
    const allowed = correcting ? 0.03 : starting ? START_TOLERANCE : TOLERANCE;
    const rate = off < allowed ? 1 : drift > 0 ? 0.98 : 1.02;
    if (video.playbackRate !== rate) video.playbackRate = rate;
  }

  /** Browsers block sound until the person has tapped the page once. */
  play() {
    this.video.play().then(
      () => this.onBlocked(false),
      (error: DOMException) => error.name === "NotAllowedError" && this.onBlocked(true),
    );
  }

  private jumpTo(target: number) {
    const loaded = this.isLoaded(target);
    this.jump = { started: loaded ? 0 : performance.now(), ahead: !loaded };
    this.video.playbackRate = 1;
    this.video.currentTime = Math.min(this.duration, target + (loaded ? 0.05 : this.lead));
  }

  private isLoaded(time: number) {
    const { buffered } = this.video;
    for (let i = 0; i < buffered.length; i++) if (time >= buffered.start(i) && time < buffered.end(i) - 0.5) return true;
    return false;
  }
}
