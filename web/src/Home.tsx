import { useEffect, useState } from "react";
import { MAX_MEMBERS, MAX_TITLE_LENGTH, ROOM_HOURS, type Me, type RoomSummary } from "../../shared/protocol.ts";
import { Seats } from "./Seats.tsx";
import { api, ApiError, copy, Problem, Site, Ticket, timeLeft, useSubmit } from "./ui.tsx";

/** For guests without an account: the last room they were in, if it's still open. */
function BackToRoom() {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let id: string | null = null;
    try { id = localStorage.getItem("room"); } catch { /* Private browsing. */ }
    if (!id || !/^[\w-]+$/.test(id)) return;
    api("GET", `/rooms/${id}/me`).then(
      () => setOpen(id),
      (error: ApiError) => { if (error.status === 401 || error.status === 404) try { localStorage.removeItem("room"); } catch { /* Private browsing. */ } },
    );
  }, []);
  return open && <p className="back"><span>Your room is still open.</span><a className="button" href={`/r/${open}`}>Go back in</a></p>;
}

/** Chrome's offer to install the page as an app. It arrives early and only once, so it is caught here and kept. */
interface InstallOffer extends Event { prompt(): Promise<unknown> }
let installOffer: InstallOffer | null = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installOffer = e as InstallOffer;
  window.dispatchEvent(new Event("installable"));
});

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

/** The screen, the light from the projector and a row of seats: what a room looks like. */
function Theatre() {
  return (
    <figure className="theatre" aria-hidden="true">
      <div className="screen-art">
        <div className="scene" />
        <p className="scene-bubble"><strong>Tobi</strong> wait for this part</p>
        <p className="scene-cue">Are you seeing this too?</p>
      </div>
      <div className="beam" />
      <Seats seats={[
        { id: "a", name: "Ada", remote: true },
        { id: "t", name: "Tobi", speaking: true, note: "Talking" },
        { id: "k", name: "Kemi" },
        { id: "y", name: "You" },
      ]} />
    </figure>
  );
}

export function Landing() {
  return (
    <Site account={null} here="home" wide>
      <BackToRoom />
      <section className="hero">
        <div className="hero-text">
          <h1>Watch together from anywhere.</h1>
          <p className="lead">Open a room, upload a film from your phone and send the link. Everyone sees the same moment, and you can talk while it plays.</p>
          <div className="row">
            <a className="button" href="/signup">Sign up</a>
            <a className="button quiet" href="/signin">Sign in</a>
            <InstallButton />
          </div>
          <p className="quiet-text">Sign-up needs an invite code. Got a link to a room? Just open it. You don’t need an account to join.</p>
        </div>
        <Theatre />
      </section>

      <section className="steps" aria-labelledby="how">
        <h2 id="how">How it works</h2>
        <ol>
          <li><h3>Open a room</h3><p>Name it and choose when it closes. Up to {MAX_MEMBERS} people can take a seat.</p></li>
          <li><h3>Invite your people</h3><p>Send the link, or add friends by their ROOMPLAY username.</p></li>
          <li><h3>Press play</h3><p>Everyone stays in step. Talk with earphones or on speaker, or type in the chat.</p></li>
        </ol>
      </section>

      <section className="private">
        <h2>Private by design</h2>
        <p>Only people you invite can get in. Films are deleted when the room closes, after 24 hours at most. Nothing you watch is public.</p>
      </section>
    </Site>
  );
}

function RoomTicket({ room, now }: { room: RoomSummary; now: number }) {
  const inside = room.online ? `${room.online} inside now` : `${room.people} of ${MAX_MEMBERS} seats taken`;
  return (
    <li>
      <Ticket head={<><h3>{room.title}</h3><p className="quiet-text">{room.yours ? "Hosted by you" : `Hosted by ${room.hostName}`}</p></>}>
        <dl className="facts">
          <div><dt>Closes in</dt><dd>{timeLeft(room.expiresAt - now)}</dd></div>
          <div><dt>People</dt><dd>{inside}</dd></div>
          <div><dt>Film</dt><dd className="film-name">{room.film ?? "Not uploaded yet"}</dd></div>
        </dl>
        <a className="button" href={`/r/${room.id}`}>Go in</a>
      </Ticket>
    </li>
  );
}

export function Dashboard({ me }: { me: Me }) {
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState("");
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const form = useSubmit(async (f) => {
    const { roomId } = await api<{ roomId: string }>("POST", "/rooms", { title: String(f.get("title") ?? "").trim(), hours: Number(f.get("hours")) });
    location.assign(`/r/${roomId}`);
  });
  const mine = me.rooms.filter((r) => r.yours).length;
  const full = me.roomLimit !== null && mine >= me.roomLimit;
  const hours = ROOM_HOURS.filter((h) => h <= me.maxRoomHours);
  const handle = `@${me.account.username}`;

  return (
    <Site account={me.account} here="home" wide>
      <div className="dash">
        <section className="stack">
          <h1>Your rooms</h1>
          {me.rooms.length ? (
            <ul className="tickets">{me.rooms.map((r) => <RoomTicket key={r.id} room={r} now={now} />)}</ul>
          ) : (
            <p className="nothing">No rooms open right now. Open one, or tell friends your username so they can add you to theirs.</p>
          )}
        </section>

        <aside className="stack">
          <section className="panel">
            <h2>Open a new room</h2>
            {full ? (
              <p>You have {mine} rooms open, the most you can have at once. End one to open another.</p>
            ) : (
              <form className="form" onSubmit={form.onSubmit}>
                <div className="field">
                  <label htmlFor="title">Room name</label>
                  <input id="title" name="title" maxLength={MAX_TITLE_LENGTH} placeholder={`${me.account.name}’s room`} autoComplete="off" />
                </div>
                <div className="field">
                  <label htmlFor="hours">Delete everything after</label>
                  <select id="hours" name="hours" defaultValue={hours.includes(6) ? 6 : hours[0]}>
                    {hours.map((h) => <option key={h} value={h}>{h} hours</option>)}
                  </select>
                </div>
                <button className="button" disabled={form.busy}>{form.busy ? "Opening…" : "Open room"}</button>
                <Problem text={form.error} />
              </form>
            )}
          </section>
          <section className="panel">
            <h2>Your username</h2>
            <p>Friends with an account can add you to their rooms with it.</p>
            <div className="row">
              <strong className="handle">{handle}</strong>
              <button className="button quiet small" onClick={() => void copy(handle).then((ok) => setCopied(ok ? "Copied." : ""))}>Copy</button>
              <span className="quiet-text" role="status">{copied}</span>
            </div>
          </section>
          <InstallButton />
        </aside>
      </div>
    </Site>
  );
}
