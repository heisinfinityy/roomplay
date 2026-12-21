import { positionAt, type Playback } from "../../shared/protocol.ts";

/**
 * Keeps one <video> at the position the server says.
 * Small drift is closed by playing slightly faster or slower, which nobody notices.
 * A jump is used only when someone is far off, because each jump may mean loading again.
 */
export class VideoSync {
  private playback: Playback = { playing: false, position: 0, at: 0 };
  private timer = 0;
  /** Seconds the last jump took to load. The next jump aims that far ahead. */
  private lead = 0.3;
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
    this.timer = window.setInterval(() => this.tick(), 400);
  }

  stop() {
    clearInterval(this.timer);
  }

  update(playback: Playback) {
    const { playing, position, at } = this.playback;
    if (playback.playing === playing && playback.position === position && playback.at === at) return;
    this.playback = playback;
    this.jump = null;
    const wait = playback.at - this.now();
    if (playback.playing && wait > 0) window.setTimeout(() => this.tick(), wait);
    this.tick(true);
  }

  /** Where the video should be now, in seconds. */
  target = () => positionAt(this.playback, this.now(), this.duration);

  tick(changed = false) {
    const { video, playback } = this;
    if (video.readyState < 1) return;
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
    if (off > 4 || (off > 1 && this.isLoaded(target))) return this.jumpTo(target);
    const correcting = video.playbackRate !== 1;
    const rate = off < (correcting ? 0.03 : 0.08) ? 1 : 1 - Math.sign(drift) * Math.min(0.1, Math.max(0.02, off * 0.4));
    if (Math.abs(video.playbackRate - rate) > 0.005) video.playbackRate = rate;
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
