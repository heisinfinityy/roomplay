import { useCallback, useEffect, useRef, useState } from "react";
import { CHAT_KEPT, type ChatMessage, type RoomView } from "../../shared/protocol.ts";
import { api, keepAwake, readDuration, sendSubtitles, uploadVideo } from "./api.ts";
import { timeLeft } from "./ui.tsx";
import { Chat } from "./Chat.tsx";
import { RoomConnection } from "./connection.ts";
import { Icon } from "./Icon.tsx";
import { Player } from "./Player.tsx";
import { Seats, type Seat } from "./Seats.tsx";
import { useVisibleHeight } from "./viewport.ts";
import { Voice } from "./voice.ts";

const LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Try again.");

export function Room({ roomId, onOver }: { roomId: string; onOver: (why: string) => void }) {
  const [room, setRoom] = useState<RoomView | null>(null);
  const [connected, setConnected] = useState(true);
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [upload, setUpload] = useState<{ name: string; share: number } | null>(null);
  const [talking, setTalking] = useState<Set<string>>(new Set());
  const [unreachable, setUnreachable] = useState<Set<string>>(new Set());
  const [voiceVolume, setVoiceVolume] = useState(1);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [bubble, setBubble] = useState<ChatMessage | null>(null);
  const chatVisible = useRef(false);
  const [now, setNow] = useState(Date.now());
  const [, redraw] = useState(0);

  const connection = useRef<RoomConnection | null>(null);
  const voice = useRef<Voice | null>(null);
  const buffering = useRef(false);
  const uploading = useRef<AbortController | null>(null);
  const me = useRef("");
  const options = useRef<HTMLElement>(null);
  useVisibleHeight();
  const picker = useRef<HTMLInputElement>(null);
  const subtitlePicker = useRef<HTMLInputElement>(null);

  const report = useCallback(() => {
    const v = voice.current;
    connection.current?.send({ t: "status", inVoice: !!v?.joined, muted: !!v && (v.muted || v.listenOnly), buffering: buffering.current });
  }, []);

  useEffect(() => {
    const link = new RoomConnection(roomId, {
      onRoom(next) {
        voice.current ??= new Voice(next.you, (to, signal) => link.send({ t: "signal", to, signal }));
        voice.current.sync(next.members);
        me.current = next.you;
        setRoom(next);
      },
      onChat(messages, fresh) {
        // After reconnecting, the whole list comes again and replaces the old one.
        setChat((old) => (fresh ? [...old, ...messages].slice(-CHAT_KEPT) : messages));
        const last = messages.at(-1);
        const unseen = document.fullscreenElement || !chatVisible.current;
        if (fresh && last && last.memberId !== me.current && unseen) setBubble(last);
      },
      onSignal: (from, signal) => voice.current?.receive(from, signal),
      onError: setNotice,
      onConnected(up) {
        setConnected(up);
        if (up) report();
        else voice.current?.dropPeers(); // Everyone else drops us too; voice is set up again after reconnecting.
      },
      onOver,
    });
    connection.current = link;
    const clock = setInterval(() => setNow(link.serverNow()), 5_000);
    return () => {
      clearInterval(clock);
      link.close();
      voice.current?.leave();
      voice.current = null;
      uploading.current?.abort();
    };
  }, [roomId, onOver, report]);

  const inVoice = !!voice.current?.joined;
  useEffect(() => {
    if (!inVoice) return setTalking(new Set());
    const timer = setInterval(() => {
      const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));
      const [t, u] = [voice.current!.speaking(), voice.current!.unreachable()];
      setTalking((old) => (same(old, t) ? old : t));
      setUnreachable((old) => (same(old, u) ? old : u));
    }, 200);
    return () => clearInterval(timer);
  }, [inVoice]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 7_000);
    return () => clearTimeout(timer);
  }, [notice]);

  // The options appear below the seats, which may be out of view.
  useEffect(() => {
    // In braces on purpose: newer browsers return a promise here, and React would try to call it.
    void options.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  useEffect(() => {
    if (!inviting) return;
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setInviting(false); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [inviting]);

  useEffect(() => {
    if (!bubble) return;
    const timer = setTimeout(() => setBubble(null), 6_000);
    return () => clearTimeout(timer);
  }, [bubble]);

  useEffect(() => {
    if (!upload) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [upload]);

  if (!room || !connection.current) return <main className="page"><p>Finding your seat…</p></main>;

  const host = room.you === room.hostId;
  const canControl = host || room.you === room.delegateId;
  const { video } = room;
  const person = room.members.find((m) => m.id === selected);
  const inviteLink = `${(LOCAL && room.publicUrl) || location.origin}/r/${room.id}#${room.inviteKey}`;
  const dimmed = !!video?.ready && room.playback.playing;

  const seats: Seat[] = room.members.map((m) => ({
    id: m.id,
    name: m.id === room.you ? `${m.name} (you)` : m.name,
    away: !m.online,
    speaking: talking.has(m.id),
    remote: m.id === room.hostId || m.id === room.delegateId,
    note: !m.online ? "Away" : m.buffering ? "Loading…" : unreachable.has(m.id) ? "No voice link" : m.inVoice ? (m.muted ? "Muted" : "In voice") : undefined,
  }));

  async function joinVoice(earphones: boolean) {
    try {
      const { iceServers } = await api<{ iceServers: RTCIceServer[] }>("GET", `/rooms/${roomId}/ice`);
      const v = voice.current;
      if (!v || v.joined) return;
      await v.join(iceServers, earphones);
      v.setVolume(voiceVolume);
      if (v.listenOnly) setNotice("No microphone available, so you can only listen. Allow the microphone in your browser, then join voice again.");
      report();
    } catch (error) {
      setNotice(messageOf(error));
    }
    redraw((n) => n + 1);
  }
  function changeVoice(change: (v: Voice) => void) {
    change(voice.current!);
    report();
    redraw((n) => n + 1);
  }

  async function chooseFile(file: File | undefined) {
    if (!file) return;
    if (video && !confirm("This deletes the current video and uploads the new one. Continue?")) return;
    const control = new AbortController();
    uploading.current = control;
    setNotice("");
    setUpload({ name: file.name, share: 0 });
    const letSleep = keepAwake();
    try {
      const duration = await readDuration(file);
      await uploadVideo(roomId, file, duration, control.signal, (sent) => setUpload({ name: file.name, share: sent / file.size }));
    } catch (error) {
      if (!control.signal.aborted) setNotice(messageOf(error));
    }
    letSleep();
    if (uploading.current === control) setUpload(null);
  }
  async function cancelUpload() {
    uploading.current?.abort();
    setUpload(null);
    await api("DELETE", `/rooms/${roomId}/video`).catch((error) => setNotice(messageOf(error)));
  }

  async function addSubtitles(file: File | undefined) {
    if (!file) return;
    try {
      await sendSubtitles(roomId, file);
      setNotice("Subtitles added for everyone.");
    } catch (error) {
      setNotice(messageOf(error));
    }
  }
  async function removeSubtitles() {
    await api("DELETE", `/rooms/${roomId}/subtitles`).catch((error) => setNotice(messageOf(error)));
  }

  async function addGuest(username: string) {
    try {
      await api("POST", `/rooms/${roomId}/guests`, { username });
      setNotice(`@${username.replace(/^@/, "").toLowerCase()} can now come in from their room list.`);
      return true;
    } catch (error) {
      setNotice(messageOf(error));
      return false;
    }
  }
  async function removeGuest(username: string) {
    await api("DELETE", `/rooms/${roomId}/guests/${username}`).catch((error) => setNotice(messageOf(error)));
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteLink);
      setNotice("Invite link copied.");
      setInviting(false);
    } catch {
      setNotice("Copying is blocked here. Select the link and copy it.");
    }
  }
  async function finish() {
    if (host && !confirm("End the room for everyone and delete the video?")) return;
    try {
      await api(host ? "DELETE" : "POST", `/rooms/${roomId}${host ? "" : "/leave"}`);
      onOver(host ? "You ended the room. Its video was deleted." : "You left the room.");
    } catch (error) {
      setNotice(messageOf(error));
    }
  }

  return (
    <main className={dimmed ? "room dimmed" : "room"}>
      <header>
        <a className="wordmark" href="/" aria-label="ROOMPLAY home">ROOMPLAY</a>
        <span className="closing"><strong className="room-title">{room.title}</strong> <span>closes in {timeLeft(room.expiresAt - now)}</span></span>
        {host && <button className="button" onClick={() => setInviting(!inviting)} aria-expanded={inviting}>Invite</button>}
        <button className="button quiet" onClick={() => void finish()}>{host ? "End room" : "Leave"}</button>
        {inviting && host && (
          <section className="panel invite" aria-label="Invite">
            <button className="icon close" onClick={() => setInviting(false)} aria-label="Close"><Icon name="close" /></button>
            {LOCAL && !room.publicUrl ? (
              <p>This link only works on this computer. To invite others, close ROOMPLAY and start it with SHARE-WINDOWS.bat. Your room will still be here.</p>
            ) : (
              <p>Anyone with this link can take a seat. Removing someone changes the link.</p>
            )}
            <div className="row">
              <input readOnly value={inviteLink} onFocus={(e) => e.target.select()} aria-label="Invite link" />
              <button className="button" onClick={() => void copyInvite()}>Copy link</button>
              {!!navigator.share && (
                <button className="button quiet" onClick={() => void navigator.share({ title: "Watch with me on ROOMPLAY", url: inviteLink }).then(() => setInviting(false), () => {})}>Share</button>
              )}
            </div>
            <form className="row add-guest" onSubmit={(e) => {
              e.preventDefault();
              const box = e.currentTarget.elements.namedItem("username") as HTMLInputElement;
              void addGuest(box.value.trim()).then((ok) => { if (ok) box.value = ""; });
            }}>
              <label htmlFor="guest-name">Or add someone with a ROOMPLAY account</label>
              <input id="guest-name" name="username" placeholder="@username" required autoComplete="off" autoCapitalize="none" spellCheck={false}
                onFocus={(e) => { const box = e.currentTarget; setTimeout(() => box.scrollIntoView({ block: "nearest" }), 350); }} />
              <button className="button quiet">Add</button>
            </form>
            {!!room.guests?.length && (
              <ul className="guests" aria-label="Added by username">
                {room.guests.map((g) => (
                  <li key={g.username}>
                    <span>{g.name} <span className="quiet-text">@{g.username}</span></span>
                    <button className="icon" onClick={() => void removeGuest(g.username)} aria-label={`Take away @${g.username}’s access`}><Icon name="close" /></button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </header>

      {/* Catches a tap outside the invite box, so that it closes the box and presses nothing else. */}
      {inviting && <div className="backdrop" onClick={() => setInviting(false)} />}

      <div className="film">
        {video?.ready ? (
          <Player key={video.id} room={room} video={video} connection={connection.current} canControl={canControl} onBuffering={(b) => { buffering.current = b; report(); }} bubble={bubble} />
        ) : (
          <div className="stage">
            <div className="screen blank">
              {upload || video ? (
                <div className="progress">
                  <p>{upload ? `Uploading ${upload.name}` : `${video!.name} is being uploaded`}</p>
                  <progress max={1} value={upload?.share ?? video!.received / video!.size} />
                  <p>{Math.floor((upload?.share ?? video!.received / video!.size) * 100)}%{upload && ". Keep this page open and on screen."}</p>
                  {canControl && <button className="button quiet" onClick={() => void cancelUpload()}>Cancel upload</button>}
                </div>
              ) : canControl ? (
                <div className="progress">
                  <p>Choose a video from this device. MP4 (H.264) plays everywhere.</p>
                  <button className="button" onClick={() => picker.current?.click()}>Upload video</button>
                </div>
              ) : (
                <p>Waiting for the host to upload a video.</p>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="side">
        <Chat messages={chat} you={room.you} onSend={(text) => connection.current!.send({ t: "chat", text })} onVisible={(v) => (chatVisible.current = v)} />

        <footer>
          {inVoice ? (
            <>
              {!voice.current!.listenOnly && (
                <button className="button" onClick={() => changeVoice((v) => v.setMuted(!v.muted))}>
                  <Icon name={voice.current!.muted ? "micOff" : "mic"} /> {voice.current!.muted ? "Unmute" : "Mute"}
                </button>
              )}
              <button className="button quiet" onClick={() => changeVoice((v) => v.leave())}>Leave voice</button>
              <label className="voice-volume">
                Voices
                <input type="range" min={0} max={1} step={0.05} value={voiceVolume} onChange={(e) => { const next = Number(e.target.value); setVoiceVolume(next); voice.current!.setVolume(next); }} />
              </label>
            </>
          ) : (
            <>
              <button className="button" onClick={() => void joinVoice(true)}><Icon name="mic" /> Talk with earphones</button>
              <button className="button quiet" onClick={() => void joinVoice(false)}>Talk on speaker</button>
            </>
          )}
          {canControl && video?.ready && (
            <span className="files">
              {video.subtitles ? (
                <button className="button quiet" onClick={() => void removeSubtitles()}>Remove subtitles</button>
              ) : (
                <button className="button quiet" onClick={() => subtitlePicker.current?.click()}>Add subtitles</button>
              )}
              <button className="button quiet" onClick={() => picker.current?.click()}>Change video</button>
            </span>
          )}
        </footer>

        <Seats
          seats={seats}
          selected={selected}
          onSelect={host ? (id) => setSelected(id === selected || id === room.you ? null : id) : undefined}
          onInvite={host ? () => setInviting(true) : undefined}
        />

        {host && person && (
          <section className="panel" ref={options} aria-label={`Options for ${person.name}`}>
            <p>{person.name}</p>
            <div className="row">
              <button className="button" onClick={() => { connection.current!.send({ t: "delegate", memberId: person.id === room.delegateId ? null : person.id }); setSelected(null); }}>
                {person.id === room.delegateId ? "Take the remote back" : "Give the remote"}
              </button>
              <button className="button quiet" onClick={() => { if (confirm(`Remove ${person.name}? The invite link will change.`)) { connection.current!.send({ t: "remove", memberId: person.id }); setSelected(null); } }}>
                Remove from room
              </button>
            </div>
          </section>
        )}
      </div>

      <input ref={picker} type="file" accept="video/mp4,video/webm,.mp4,.m4v,.webm,.mov" hidden onChange={(e) => { void chooseFile(e.target.files?.[0]); e.target.value = ""; }} />
      {/* No file filter: many phones don't know .srt and would grey it out. */}
      <input ref={subtitlePicker} type="file" hidden aria-label="Subtitles file" onChange={(e) => { void addSubtitles(e.target.files?.[0]); e.target.value = ""; }} />
      <div className="notice" role="status">{!connected ? "Connection lost. Reconnecting…" : notice}</div>
    </main>
  );
}
