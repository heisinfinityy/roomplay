import { useCallback, useEffect, useId, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import type { AccountView, Me } from "../../shared/protocol.ts";
import { api, ApiError } from "./api.ts";

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Try again.");

/** Where to go after signing in. Only paths on this site are followed. */
export function nextPath(): string {
  const next = new URLSearchParams(location.search).get("next");
  return next && /^\/(?![/\\])/.test(next) ? next : "/";
}

/** Who is signed in: undefined while asking, null for nobody. */
export function useMe() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [failed, setFailed] = useState("");
  const load = useCallback(() => {
    setFailed("");
    api<Me>("GET", "/me").then(setMe, (error: ApiError) => (error.status === 401 ? setMe(null) : setFailed(error.message)));
  }, []);
  useEffect(load, [load]);
  return { me, setMe, failed, reload: load };
}

export function timeLeft(ms: number) {
  const minutes = Math.max(0, Math.ceil(ms / 60_000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)}\u00a0h ${minutes % 60}\u00a0min` : `${minutes}\u00a0min`;
}

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** A form's busy and error state. The action gets the form's fields. */
export function useSubmit(action: (form: FormData) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      await action(form);
    } catch (problem) {
      setError(messageOf(problem));
    }
    setBusy(false);
  }
  return { busy, error, onSubmit: (e: FormEvent<HTMLFormElement>) => void submit(e) };
}

export function Field({ label, hint, ...input }: { label: string; hint?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
      {hint && <p className="hint" id={`${id}-hint`}>{hint}</p>}
    </div>
  );
}

export const Problem = ({ text }: { text: string }) => (text ? <p className="error" role="alert">{text}</p> : null);

/** The bar at the top of every page outside a room. */
export function TopBar({ account, here }: { account?: AccountView | null; here?: "home" | "account" | "signin" | "signup" }) {
  return (
    <header className="topbar">
      <a className="wordmark" href="/">ROOMPLAY</a>
      <nav aria-label="Main">
        {account ? (
          <>
            {here !== "home" && <a className="navlink" href="/">Your rooms</a>}
            <a className="navlink you" href="/account" aria-current={here === "account" ? "page" : undefined}>
              <span className="initial" aria-hidden="true">{[...account.name][0]?.toUpperCase()}</span>
              <span className="you-name">{account.name}</span>
            </a>
          </>
        ) : account === null ? (
          <>
            {here !== "signin" && <a className="navlink" href="/signin">Sign in</a>}
            {here !== "signup" && <a className="button small" href="/signup">Sign up</a>}
          </>
        ) : null}
      </nav>
    </header>
  );
}

export function Site({ account, here, children, wide }: { account?: AccountView | null; here?: Parameters<typeof TopBar>[0]["here"]; children: ReactNode; wide?: boolean }) {
  return (
    <div className="site">
      <TopBar account={account} here={here} />
      <main className={wide ? "page wide" : "page"}>{children}</main>
    </div>
  );
}

/** Shown while the page asks who is signed in, or when it can't. */
export function Waiting({ failed, retry }: { failed: string; retry: () => void }) {
  return (
    <Site>
      {failed ? (
        <section className="stack">
          <h1>Can’t reach ROOMPLAY</h1>
          <p>{failed}</p>
          <p><button className="button" onClick={retry}>Try again</button></p>
        </section>
      ) : (
        <p className="quiet-text">Loading…</p>
      )}
    </Site>
  );
}

/** A ticket: a top part and a bottom part, torn along a dashed line. */
export function Ticket({ head, children, className = "" }: { head: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`ticket ${className}`}>
      <div className="ticket-head">{head}</div>
      <div className="ticket-body">{children}</div>
    </div>
  );
}

/** A recovery code, shown once. Continuing needs a tick to say it was saved. */
export function RecoveryCode({ code, onDone, done = "Continue" }: { code: string; onDone: () => void; done?: string }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState("");
  return (
    <section className="stack">
      <Ticket className="code" head={<p className="code-text" aria-label={`Recovery code ${code.split("").join(" ")}`}>{code}</p>}>
        <p>If you forget your password, this code is the only way back in. Keep it somewhere safe, like your notes app. ROOMPLAY can’t show it again.</p>
        <div className="row">
          <button type="button" className="button quiet" onClick={() => void copy(code).then((ok) => setCopied(ok ? "Copied." : "Copying is blocked here. Write the code down instead."))}>Copy code</button>
          <span className="quiet-text" role="status">{copied}</span>
        </div>
      </Ticket>
      <label className="check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        I’ve saved my recovery code
      </label>
      <p><button className="button" disabled={!saved} onClick={onDone}>{done}</button></p>
    </section>
  );
}

export { api, ApiError };
