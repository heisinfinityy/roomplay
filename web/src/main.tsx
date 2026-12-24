import "@fontsource-variable/bricolage-grotesque/wdth.css";
import "./style.css";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MAX_NAME_LENGTH, type Me } from "../../shared/protocol.ts";
import { AccountPage } from "./AccountPage.tsx";
import { Recover, SignIn, SignUp } from "./Auth.tsx";
import { Check } from "./Check.tsx";
import { Dashboard, Landing } from "./Home.tsx";
import { Room } from "./Room.tsx";
import { Seats } from "./Seats.tsx";
import { api, ApiError, Field, Problem, Site, useMe, useSubmit, Waiting } from "./ui.tsx";

const savedName = () => { try { return localStorage.getItem("name") ?? ""; } catch { return ""; } };
const saveName = (name: string) => { try { localStorage.setItem("name", name); } catch { /* Private browsing. */ } };
// An installed app has no address bar, so the home page must lead back to the room.
const rememberRoom = (id: string) => { try { localStorage.setItem("room", id); } catch { /* Private browsing. */ } };
/** The invite key, kept for this tab while someone signs in first. */
const keptKey = (roomId: string, key?: string) => {
  try {
    if (key) sessionStorage.setItem(`key:${roomId}`, key);
    return sessionStorage.getItem(`key:${roomId}`) ?? "";
  } catch {
    return key ?? "";
  }
};

/** Someone at the door of a room, with the invite link. */
function Door({ roomId, inviteKey, me, enter }: { roomId: string; inviteKey: string; me: Me | null; enter: () => void }) {
  const [name, setName] = useState(me?.account.name ?? savedName());
  const form = useSubmit(async () => {
    saveName(name.trim());
    await api("POST", `/rooms/${roomId}/join`, { inviteKey, name });
    enter();
  });
  const signIn = () => {
    keptKey(roomId, inviteKey);
    location.assign(`/signin?next=${encodeURIComponent(`/r/${roomId}`)}`);
  };
  return (
    <Site account={me?.account ?? null}>
      <h1>You’re invited. Take a seat.</h1>
      <Seats seats={[{ id: "host", name: "Host", remote: true }, { id: "you", name: name.trim() || "You" }]} />
      <form className="form" onSubmit={form.onSubmit}>
        <Field label="Your name" value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_NAME_LENGTH} required autoComplete="nickname"
          hint={me ? `You’re signed in as @${me.account.username}, so this room will also be in your list.` : undefined} />
        <button className="button" disabled={form.busy}>{form.busy ? "Joining…" : "Join room"}</button>
        <Problem text={form.error} />
      </form>
      {!me && <p className="quiet-text">Have an account? <button className="linklike" onClick={signIn}>Sign in first</button> to keep this room in your list.</p>}
    </Site>
  );
}

function RoomPage({ roomId }: { roomId: string }) {
  const [stage, setStage] = useState<"checking" | "door" | "inside">("checking");
  const [over, setOver] = useState("");
  const [me, setMe] = useState<Me | null>(null);
  const [inviteKey] = useState(() => location.hash.slice(1) || keptKey(roomId));

  useEffect(() => {
    (async () => {
      try {
        await api("GET", `/rooms/${roomId}/me`);
        return setStage("inside");
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
      }
      const account = await api<Me>("GET", "/me").catch(() => null);
      setMe(account);
      // Signed in: your own rooms, and rooms you were added to by username, open straight away.
      if (account && (!inviteKey || account.rooms.some((r) => r.id === roomId))) {
        try {
          await api("POST", `/rooms/${roomId}/join`, {});
          return setStage("inside");
        } catch (error) {
          if (!inviteKey) throw error;
        }
      }
      if (inviteKey) return setStage("door");
      if (!account) location.assign(`/signin?next=${encodeURIComponent(`/r/${roomId}`)}`);
      else throw new ApiError(403, "You aren’t invited to this room. Ask the host to add your username, or to send you the invite link.");
    })().catch((error: Error) => setOver(error.message));
  }, [roomId, inviteKey]);
  useEffect(() => {
    // Once inside, the cookie is enough. The key shouldn't stay visible in the address bar.
    if (stage === "inside") rememberRoom(roomId);
    if (stage === "inside" && location.hash) history.replaceState(null, "", location.pathname);
  }, [stage, roomId]);
  const finish = useCallback((why: string) => setOver(why), []);

  if (over) {
    return (
      <Site account={me?.account}>
        <h1>{over}</h1>
        <p><a className="button" href="/">{me ? "Back to your rooms" : "Go to the home page"}</a></p>
      </Site>
    );
  }
  if (stage === "checking") return <Site><p className="quiet-text">Finding the room…</p></Site>;
  if (stage === "inside") return <Room roomId={roomId} onOver={finish} />;
  return <Door roomId={roomId} inviteKey={inviteKey} me={me} enter={() => setStage("inside")} />;
}

/** Pages that need to know who is signed in. */
function Signed({ page }: { page: "home" | "account" | "signin" | "signup" | "recover" }) {
  const { me, failed, reload } = useMe();
  useEffect(() => {
    // Signed in already: the sign-in pages have nothing to do.
    if (me && page !== "home" && page !== "account") location.replace("/");
    if (me === null && page === "account") location.replace("/signin?next=/account");
  }, [me, page]);
  if (me === undefined || (me && page !== "home" && page !== "account") || (me === null && page === "account")) return <Waiting failed={failed} retry={reload} />;
  if (page === "home") return me ? <Dashboard me={me} /> : <Landing />;
  if (page === "account") return <AccountPage me={me!} />;
  return page === "signin" ? <SignIn /> : page === "signup" ? <SignUp /> : <Recover />;
}

const path = location.pathname.replace(/\/+$/, "") || "/";
const roomId = /^\/r\/([\w-]+)$/.exec(path)?.[1];
const pages = { "/": "home", "/account": "account", "/signin": "signin", "/signup": "signup", "/recover": "recover" } as const;
const page = pages[path as keyof typeof pages];
createRoot(document.getElementById("root")!).render(
  roomId ? <RoomPage roomId={roomId} /> : path === "/check" ? <Check /> : page ? <Signed page={page} /> : <Site><h1>This page doesn’t exist.</h1><p><a className="button" href="/">Go to the home page</a></p></Site>,
);
