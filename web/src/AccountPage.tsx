import { useCallback, useEffect, useState } from "react";
import { MAX_NAME_LENGTH, MIN_PASSWORD_LENGTH, type AdminView, type Me } from "../../shared/protocol.ts";
import { api, copy, Field, messageOf, Problem, RecoveryCode, Site, Ticket, useSubmit } from "./ui.tsx";

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

function Saved({ text }: { text: string }) {
  return text ? <p className="saved" role="status">{text}</p> : null;
}

/** For the owner: invite codes to hand out, and everyone who has an account. */
function OwnerTools({ you }: { you: string }) {
  const [view, setView] = useState<AdminView | null>(null);
  const [problem, setProblem] = useState("");
  const [shown, setShown] = useState<{ username: string; code: string } | null>(null);
  const [note, setNote] = useState("");
  const load = useCallback(() => void api<AdminView>("GET", "/admin").then(setView, (e) => setProblem(messageOf(e))), []);
  useEffect(load, [load]);
  const make = useSubmit(async (f) => {
    await api("POST", "/admin/codes", { uses: Number(f.get("uses")) });
    load();
  });
  const act = (run: () => Promise<unknown>) => void run().then(load, (e) => setProblem(messageOf(e)));
  const link = (code: string) => `${location.origin}/signup?code=${code}`;

  return (
    <>
      <section className="panel" aria-labelledby="codes">
        <h2 id="codes">Invite codes</h2>
        <p>People need one of these to sign up. Send the link and the code fills itself in.</p>
        <form className="row" onSubmit={make.onSubmit}>
          <label className="inline">
            Uses
            <select name="uses" defaultValue="1">
              {[1, 5, 20].map((n) => <option key={n} value={n}>{n === 1 ? "1 person" : `${n} people`}</option>)}
            </select>
          </label>
          <button className="button" disabled={make.busy}>Make a code</button>
        </form>
        <Problem text={make.error || problem} />
        <Saved text={note} />
        {view && (view.codes.length ? (
          <ul className="tickets small">
            {view.codes.map((c) => (
              <li key={c.code}>
                <Ticket className="code" head={<p className="code-text">{c.code}</p>}>
                  <p className="quiet-text">{c.usesLeft === 1 ? "1 sign-up left" : `${c.usesLeft} sign-ups left`}{c.used ? `, used ${c.used} ${c.used === 1 ? "time" : "times"}` : ""}</p>
                  <div className="row">
                    <button className="button quiet small" onClick={() => void copy(link(c.code)).then((ok) => setNote(ok ? `Link for ${c.code} copied.` : "Copying is blocked here."))}>Copy link</button>
                    {!!navigator.share && (
                      <button className="button quiet small" onClick={() => void navigator.share({ title: "Join me on ROOMPLAY", url: link(c.code) }).catch(() => {})}>Share</button>
                    )}
                    <button className="button quiet small" onClick={() => act(() => api("DELETE", `/admin/codes/${c.code}`))}>Delete</button>
                  </div>
                </Ticket>
              </li>
            ))}
          </ul>
        ) : <p className="quiet-text">No codes yet.</p>)}
      </section>

      <section className="panel" aria-labelledby="people">
        <h2 id="people">People</h2>
        {view && (
          <ul className="people">
            {view.accounts.map((a) => (
              <li key={a.username}>
                <div>
                  <strong>{a.name}</strong> <span className="quiet-text">@{a.username}</span>
                  <p className="quiet-text">{a.owner ? "Owner. " : ""}Joined {day(a.createdAt)}. {a.rooms === 1 ? "1 room open." : `${a.rooms} rooms open.`}</p>
                  {shown?.username === a.username && (
                    <p className="saved">New recovery code for @{a.username}: <strong className="code-inline">{shown.code}</strong>. Send it to them privately. Their old code no longer works.</p>
                  )}
                </div>
                {a.username !== you && (
                  <div className="row">
                    <button className="button quiet small" onClick={() => act(async () => {
                      if (!confirm(`Make a new recovery code for @${a.username}? Their old one stops working.`)) return;
                      const { recoveryCode } = await api<{ recoveryCode: string }>("POST", `/admin/accounts/${a.username}/recovery`);
                      setShown({ username: a.username, code: recoveryCode });
                    })}>New recovery code</button>
                    <button className="button quiet small" onClick={() => act(async () => {
                      if (!confirm(`Remove @${a.username}? Their account and the rooms they host are deleted.`)) return;
                      await api("DELETE", `/admin/accounts/${a.username}`);
                    })}>Remove</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <p><a href="/check">Run the setup check</a></p>
      </section>
    </>
  );
}

export function AccountPage({ me: first }: { me: Me }) {
  const [me, setMe] = useState(first);
  const [recovery, setRecovery] = useState("");
  const [saved, setSaved] = useState({ name: "", password: "" });
  const { account } = me;

  const rename = useSubmit(async (f) => {
    setMe(await api<Me>("PATCH", "/me", { name: f.get("name") }));
    setSaved((s) => ({ ...s, name: "Name saved." }));
  });
  const password = useSubmit(async (f) => {
    await api("POST", "/me/password", { current: f.get("current"), password: f.get("password") });
    setSaved((s) => ({ ...s, password: "Password changed. You’re signed out on your other devices." }));
  });
  const newRecovery = useSubmit(async (f) => {
    setRecovery((await api<{ recoveryCode: string }>("POST", "/me/recovery", { password: f.get("password") })).recoveryCode);
  });
  const remove = useSubmit(async (f) => {
    if (!confirm("Delete your account? Rooms you host close for everyone, and their films are deleted.")) return;
    await api("DELETE", "/me", { password: f.get("password") });
    location.assign("/");
  });

  return (
    <Site account={account} here="account">
      <h1>Your account</h1>
      <div className="stack">
        <section className="panel" aria-labelledby="profile">
          <h2 id="profile">Profile</h2>
          <p>Your username is <strong>@{account.username}</strong>. It can’t be changed.</p>
          <form className="form" onSubmit={rename.onSubmit}>
            <Field label="Name" name="name" defaultValue={account.name} required maxLength={MAX_NAME_LENGTH} hint="Shown on your seat in rooms you join from now on." />
            <button className="button" disabled={rename.busy}>Save name</button>
            <Problem text={rename.error} />
            <Saved text={saved.name} />
          </form>
        </section>

        <section className="panel" aria-labelledby="password">
          <h2 id="password">Password</h2>
          <form className="form" onSubmit={password.onSubmit}>
            <input type="text" name="username" value={account.username} autoComplete="username" readOnly hidden />
            <Field label="Current password" name="current" type="password" required autoComplete="current-password" />
            <Field label="New password" name="password" type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" hint={`At least ${MIN_PASSWORD_LENGTH} characters.`} />
            <button className="button" disabled={password.busy}>Change password</button>
            <Problem text={password.error} />
            <Saved text={saved.password} />
          </form>
        </section>

        <section className="panel" aria-labelledby="recovery">
          <h2 id="recovery">Recovery code</h2>
          {recovery ? (
            <RecoveryCode code={recovery} done="Done" onDone={() => setRecovery("")} />
          ) : (
            <form className="form" onSubmit={newRecovery.onSubmit}>
              <p>Lost your recovery code? Make a new one. The old one stops working.</p>
              <Field label="Password" name="password" type="password" required autoComplete="current-password" />
              <button className="button quiet" disabled={newRecovery.busy}>Make a new recovery code</button>
              <Problem text={newRecovery.error} />
            </form>
          )}
        </section>

        {account.owner && <OwnerTools you={account.username} />}

        <section className="panel" aria-labelledby="out">
          <h2 id="out">Sign out</h2>
          <p><button className="button quiet" onClick={() => void api("POST", "/signout").finally(() => location.assign("/"))}>Sign out on this device</button></p>
        </section>

        <section className="panel danger" aria-labelledby="delete">
          <h2 id="delete">Delete your account</h2>
          <form className="form" onSubmit={remove.onSubmit}>
            <p>This can’t be undone. Rooms you host close for everyone.</p>
            <Field label="Password" name="password" type="password" required autoComplete="current-password" />
            <button className="button quiet" disabled={remove.busy}>Delete account</button>
            <Problem text={remove.error} />
          </form>
        </section>
      </div>
    </Site>
  );
}
