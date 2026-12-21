import "@fontsource-variable/bricolage-grotesque/wdth.css";
import "./style.css";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MAX_NAME_LENGTH } from "../../shared/protocol.ts";
import { api, ApiError } from "./api.ts";
import { Check } from "./Check.tsx";
import { Room } from "./Room.tsx";
import { Seats } from "./Seats.tsx";

const savedName = () => { try { return localStorage.getItem("name") ?? ""; } catch { return ""; } };
const saveName = (name: string) => { try { localStorage.setItem("name", name); } catch { /* Private browsing. */ } };

// An installed app has no address bar, so the home page must lead back to the room.
const LAST_ROOM = "room";
const rememberRoom = (id: string | null) => { try { if (id) localStorage.setItem(LAST_ROOM, id); else localStorage.removeItem(LAST_ROOM); } catch { /* Private browsing. */ } };
const lastRoom = () => { try { return localStorage.getItem(LAST_ROOM); } catch { return null; } };

/** Chrome's offer to install the page as an app. It arrives early and only once, so it is caught here and kept. */
interface InstallOffer extends Event { prompt(): Promise<unknown> }
let installOffer: InstallOffer | null = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installOffer = e as InstallOffer;
  window.dispatchEvent(new Event("installable"));
});

function BackToRoom() {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const id = lastRoom();
    if (!id || !/^[\w-]+$/.test(id)) return;
    api("GET", `/rooms/${id}/me`).then(
      () => setOpen(id),
      (error: ApiError) => { if (error.status === 401 || error.status === 404) rememberRoom(null); },
    );
  }, []);
  return open && <p className="back"><span>Your room is still open.</span><a className="button" href={`/r/${open}`}>Go back in</a></p>;
}

function InstallButton() {
  const [offer, setOffer] = useState(installOffer);
  useEffect(() => {
    const show = () => setOffer(installOffer);
    window.addEventListener("installable", show);
    return () => window.removeEventListener("installable", show);
  }, []);
  if (!offer) return null;
  // Each offer works once.
  return <button type="button" className="button quiet" onClick={() => { void offer.prompt(); installOffer = null; setOffer(null); }}>Install as an app</button>;
}

/** A form beside the seat row; the name appears on its seat while it is typed. */
function Entrance({ title, action, taken, submit, children, top, bottom }: { top?: ReactNode; bottom?: ReactNode; title: string; action: string; taken: number; submit: (name: string, form: FormData) => Promise<void>; children?: ReactNode }) {
  const [name, setName] = useState(savedName);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      saveName(name.trim());
      await submit(name, new FormData(e.currentTarget));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Something went wrong. Try again.");
      setBusy(false);
    }
  }
  const others = Array.from({ length: taken }, () => ({ id: "host", name: "Host", remote: true }));
  return (
    <main className="page">
      <strong className="wordmark">ROOMPLAY</strong>
      {top}
      <h1>{title}</h1>
      <Seats seats={[...others, { id: "you", name: name.trim() || "You", remote: taken === 0 }]} />
      <form onSubmit={(e) => void send(e)}>
        <label>Your name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_NAME_LENGTH} required autoComplete="nickname" /></label>
        {children}
        <button className="button" disabled={busy}>{action}</button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
      {bottom}
    </main>
  );
}

function Home() {
  return (
    <Entrance
      title="Open a room and watch together"
      top={<BackToRoom />}
      bottom={<InstallButton />}
      action="Open room"
      taken={0}
      submit={async (name, form) => {
        const { roomId } = await api<{ roomId: string }>("POST", "/rooms", { name, hours: Number(form.get("hours")), passcode: form.get("passcode") });
        location.assign(`/r/${roomId}`);
      }}
    >
      <label>
        Delete everything after
        <select name="hours" defaultValue="6">
          {[3, 6, 12, 24].map((h) => <option key={h} value={h}>{h} hours</option>)}
        </select>
      </label>
      <label>Host passcode<input name="passcode" type="password" required autoComplete="current-password" /></label>
      <p className="hint">Only the host needs the passcode. Guests join with a link. <a href="/check">Check the setup</a></p>
    </Entrance>
  );
}

function RoomPage({ roomId }: { roomId: string }) {
  const [stage, setStage] = useState<"checking" | "door" | "inside">("checking");
  const [over, setOver] = useState("");
  const [inviteKey] = useState(() => location.hash.slice(1));

  useEffect(() => {
    api("GET", `/rooms/${roomId}/me`).then(
      () => setStage("inside"),
      (error: ApiError) => {
        if (error.status === 401 && inviteKey) setStage("door");
        else setOver(error.message);
      },
    );
  }, [roomId, inviteKey]);
  useEffect(() => {
    // Once inside, the cookie is enough. The key shouldn't stay visible in the address bar.
    if (stage === "inside") rememberRoom(roomId);
    if (stage === "inside" && location.hash) history.replaceState(null, "", location.pathname);
  }, [stage, roomId]);
  const finish = useCallback((why: string) => setOver(why), []);

  if (over) {
    return (
      <main className="page">
        <strong className="wordmark">ROOMPLAY</strong>
        <h1>{over}</h1>
        <p><a className="button" href="/">Open a new room</a></p>
      </main>
    );
  }
  if (stage === "checking") return <main className="page"><p>Finding the room…</p></main>;
  if (stage === "inside") return <Room roomId={roomId} onOver={finish} />;
  return (
    <Entrance title="You’re invited. Take a seat." action="Join room" taken={1} submit={async (name) => {
      await api("POST", `/rooms/${roomId}/join`, { inviteKey, name });
      setStage("inside");
    }} />
  );
}

const roomId = /^\/r\/([\w-]+)\/?$/.exec(location.pathname)?.[1];
createRoot(document.getElementById("root")!).render(roomId ? <RoomPage roomId={roomId} /> : location.pathname === "/check" ? <Check /> : <Home />);
