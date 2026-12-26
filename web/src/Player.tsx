import { useEffect, useRef, useState } from "react";
import type * as React from "react";
import type { RoomView, VideoInfo } from "../../shared/protocol.ts";
import type { RoomConnection } from "./connection.ts";
import { Icon } from "./Icon.tsx";
import { VideoSync } from "./sync.ts";

export function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** Only phones and tablets can turn their screen, and only in full screen. Elsewhere asking does nothing. */
const orientation = screen.orientation as (ScreenOrientation & { lock?: (to: string) => Promise<void> }) | undefined;
const canTurn = window.matchMedia("(pointer: coarse)").matches && !!orientation?.lock;
const turnScreen = (to: "landscape" | "portrait") => void orientation?.lock?.(to).catch(() => {});

interface Props {
  room: RoomView;
  video: VideoInfo;
  connection: RoomConnection;
  canControl: boolean;
  onBuffering: (buffering: boolean) => void;
  /** A new chat message to show over the film for a moment. */
  bubble: { name: string; text: string } | null;
}

export function Player({ room, video, connection, canControl, onBuffering, bubble }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const element = useRef<HTMLVideoElement>(null);
  const sync = useRef<VideoSync | null>(null);
  const [time, setTime] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [broken, setBroken] = useState(false);
  const [loading, setLoading] = useState(false);
  const [volume, setVolume] = useState(1);
  const [silent, setSilent] = useState(false);
  const [subtitlesOn, setSubtitlesOn] = useState(true);
  const [full, setFull] = useState(false);
  const [tall, setTall] = useState(false);
  const lastTap = useRef({ at: 0, side: 0 });

  const reportBuffering = useRef(onBuffering);
  reportBuffering.current = onBuffering;

  useEffect(() => {
    const v = element.current!;
    const keeper = new VideoSync(v, video.duration, () => connection.serverNow(), setBlocked);
    sync.current = keeper;
    let since = 0;
    let told = false;
    const timer = setInterval(() => {
      setTime(keeper.target());
      const starved = !v.paused && !v.ended && v.readyState < 3;
      since = starved ? since || Date.now() : 0;
      const buffering = starved && Date.now() - since > 700;
      if (buffering !== told) {
        told = buffering;
        setLoading(buffering);
        reportBuffering.current(buffering);
      }
    }, 250);
    return () => {
      keeper.stop();
      clearInterval(timer);
      if (told) reportBuffering.current(false);
    };
  }, [connection, video.id, video.duration]);

  useEffect(() => sync.current?.update(room.playback), [room.playback, video.id]);

  const ended = time >= video.duration - 0.05;
  const playing = room.playback.playing && !ended;
  const toggle = () => connection.send({ t: playing ? "pause" : "play" });
  const seek = (position: number) => connection.send({ t: "seek", position: Math.min(Math.max(0, position), video.duration) });
  const skip = (seconds: number) => connection.send({ t: "skip", seconds });

  const subtitles = video.subtitles;
  useEffect(() => {
    for (const track of element.current!.textTracks) track.mode = subtitlesOn ? "showing" : "disabled";
  }, [subtitlesOn, subtitles?.id]);

  /** Tapping the film twice, on its left or right side, goes back or forward. */
  const tap = (e: React.PointerEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const place = (e.clientX - box.left) / box.width;
    const side = place < 0.35 ? -1 : place > 0.65 ? 1 : 0;
    const again = side !== 0 && side === lastTap.current.side && e.timeStamp - lastTap.current.at < 350;
    lastTap.current = { at: again ? 0 : e.timeStamp, side };
    if (again && canControl) skip(10 * side);
  };
  const fullscreen = () => {
    const v = element.current as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (stage.current?.requestFullscreen) {
      // Phones turn sideways for a wide film. One filmed upright fits better upright.
      stage.current.requestFullscreen().then(() => v.videoWidth >= v.videoHeight && turnScreen("landscape"), () => {});
    } else v.webkitEnterFullscreen?.(); // iPhone: its own player turns with the phone
  };
  useEffect(() => {
    const changed = () => {
      setFull(!!document.fullscreenElement);
      if (!document.fullscreenElement) orientation?.unlock?.();
    };
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest?.("input, button, select, textarea, a")) return;
    if (e.key === "f") fullscreen();
    else if (!canControl) return;
    else if (e.key === " ") toggle();
    else if (e.key === "ArrowLeft") skip(-10);
    else if (e.key === "ArrowRight") skip(10);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const listen = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  return (
    <div className="stage" ref={stage}>
      <div className={tall ? "screen tall" : "screen"} onPointerUp={tap}>
        <video
          key={video.id}
          ref={element}
          src={`/api/rooms/${room.id}/video/${video.id}`}
          playsInline
          disablePictureInPicture
          preload="auto"
          onError={() => setBroken(true)}
          onLoadedMetadata={(e) => {
            setTall(e.currentTarget.videoHeight > e.currentTarget.videoWidth);
            sync.current?.tick(true);
          }}
        >
          {subtitles && <track key={subtitles.id} kind="subtitles" label={subtitles.name} src={`/api/rooms/${room.id}/subtitles/${subtitles.id}`} default />}
        </video>
        {broken ? (
          <p className="overlay">This browser can’t play the video, or the video was removed. Try Chrome, or ask for an MP4 with H.264.</p>
        ) : blocked ? (
          <button className="overlay" onClick={() => sync.current?.play()}>
            <span className="button">Watch with sound</span>
          </button>
        ) : loading ? (
          <p className="overlay soft">Loading…</p>
        ) : null}
        {bubble && <p className="bubble"><strong>{bubble.name}</strong> {bubble.text}</p>}
      </div>

      <div className="controls">
        {canControl && (
          <>
            <button className="icon skip" onClick={() => skip(-10)} aria-label="Back 10 seconds"><Icon name="back" label="10" /></button>
            <button className="icon main" onClick={toggle} aria-label={playing ? "Pause for everyone" : "Play for everyone"}>
              <Icon name={playing ? "pause" : "play"} />
            </button>
            <button className="icon skip" onClick={() => skip(10)} aria-label="Forward 10 seconds"><Icon name="forward" label="10" /></button>
          </>
        )}
        <span className="time">{clock(scrub ?? time)}</span>
        <input
          className="scrub"
          type="range"
          min={0}
          max={video.duration}
          step={0.1}
          value={scrub ?? time}
          disabled={!canControl}
          aria-label="Position in the video"
          aria-valuetext={clock(scrub ?? time)}
          onChange={(e) => setScrub(Number(e.target.value))}
          onPointerUp={(e) => { seek(Number(e.currentTarget.value)); setScrub(null); }}
          onKeyUp={(e) => { if (scrub !== null) { seek(Number(e.currentTarget.value)); setScrub(null); } }}
        />
        <span className="time">{clock(video.duration)}</span>
        <button
          className="icon"
          aria-label={silent ? "Turn film sound on" : "Turn film sound off"}
          onClick={() => { element.current!.muted = !silent; setSilent(!silent); }}
        >
          <Icon name={silent ? "silent" : "sound"} />
        </button>
        <input
          className="volume"
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={volume}
          aria-label="Film volume"
          onChange={(e) => { const next = Number(e.target.value); element.current!.volume = next; setVolume(next); }}
        />
        {subtitles && (
          <button className={subtitlesOn ? "icon on" : "icon"} onClick={() => setSubtitlesOn(!subtitlesOn)} aria-pressed={subtitlesOn} aria-label="Subtitles"><Icon name="subtitles" /></button>
        )}
        {full && canTurn && (
          <button className="icon" onClick={() => turnScreen(orientation!.type.startsWith("landscape") ? "portrait" : "landscape")} aria-label="Turn the screen"><Icon name="turn" /></button>
        )}
        <button className="icon" onClick={fullscreen} aria-label="Full screen"><Icon name="full" /></button>
      </div>
    </div>
  );
}
