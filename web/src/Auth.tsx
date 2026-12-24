import { useState } from "react";
import { MAX_NAME_LENGTH, MIN_PASSWORD_LENGTH, type Me } from "../../shared/protocol.ts";
import { api, Field, nextPath, Problem, RecoveryCode, Site, useSubmit } from "./ui.tsx";

const savedName = () => { try { return localStorage.getItem("name") ?? ""; } catch { return ""; } };
const nextQuery = () => (nextPath() === "/" ? "" : `?next=${encodeURIComponent(nextPath())}`);

export function SignUp() {
  const [recovery, setRecovery] = useState("");
  const code = new URLSearchParams(location.search).get("code") ?? "";
  const form = useSubmit(async (f) => {
    const answer = await api<Me & { recoveryCode: string }>("POST", "/signup", {
      code: f.get("code"), name: f.get("name"), username: f.get("username"), password: f.get("password"),
    });
    setRecovery(answer.recoveryCode);
  });
  if (recovery) {
    return (
      <Site>
        <h1>Save your recovery code</h1>
        <RecoveryCode code={recovery} onDone={() => location.assign(nextPath())} />
      </Site>
    );
  }
  return (
    <Site account={null} here="signup">
      <h1>Create your account</h1>
      <form className="form" onSubmit={form.onSubmit}>
        <Field label="Invite code" name="code" defaultValue={code} required autoComplete="off" autoCapitalize="characters" spellCheck={false}
          hint="Sign-up is by invitation. Ask the person who runs ROOMPLAY for a code." />
        <Field label="Your name" name="name" defaultValue={savedName()} required maxLength={MAX_NAME_LENGTH} autoComplete="nickname" hint="Shown on your seat in a room." />
        <Field label="Username" name="username" required minLength={3} maxLength={20} pattern="@?[A-Za-z0-9][A-Za-z0-9_.]{2,19}" autoComplete="username" autoCapitalize="none" spellCheck={false}
          hint="Friends add you to rooms with this. Letters, numbers, dots and underscores." />
        <Field label="Password" name="password" type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" hint={`At least ${MIN_PASSWORD_LENGTH} characters.`} />
        <button className="button" disabled={form.busy}>{form.busy ? "Creating…" : "Create account"}</button>
        <Problem text={form.error} />
      </form>
      <p className="quiet-text">Already have an account? <a href={`/signin${nextQuery()}`}>Sign in</a></p>
    </Site>
  );
}

export function SignIn() {
  const form = useSubmit(async (f) => {
    await api("POST", "/signin", { username: f.get("username"), password: f.get("password") });
    location.assign(nextPath());
  });
  return (
    <Site account={null} here="signin">
      <h1>Sign in</h1>
      <form className="form" onSubmit={form.onSubmit}>
        <Field label="Username" name="username" required autoComplete="username" autoCapitalize="none" spellCheck={false} />
        <Field label="Password" name="password" type="password" required autoComplete="current-password" />
        <button className="button" disabled={form.busy}>{form.busy ? "Signing in…" : "Sign in"}</button>
        <Problem text={form.error} />
      </form>
      <p className="quiet-text"><a href={`/recover${nextQuery()}`}>Forgot your password?</a></p>
      <p className="quiet-text">New here? <a href={`/signup${nextQuery()}`}>Create an account</a></p>
    </Site>
  );
}

export function Recover() {
  const [recovery, setRecovery] = useState("");
  const form = useSubmit(async (f) => {
    const answer = await api<{ recoveryCode: string }>("POST", "/recover", {
      username: f.get("username"), recoveryCode: f.get("recoveryCode"), password: f.get("password"),
    });
    setRecovery(answer.recoveryCode);
  });
  if (recovery) {
    return (
      <Site>
        <h1>Your password is changed</h1>
        <p className="lead">Your old recovery code no longer works. Here is your new one.</p>
        <RecoveryCode code={recovery} onDone={() => location.assign(nextPath())} />
      </Site>
    );
  }
  return (
    <Site account={null}>
      <h1>Reset your password</h1>
      <p className="lead">Use the recovery code you saved when you made your account. Lost it too? Ask the person who runs ROOMPLAY to make you a new one.</p>
      <form className="form" onSubmit={form.onSubmit}>
        <Field label="Username" name="username" required autoComplete="username" autoCapitalize="none" spellCheck={false} />
        <Field label="Recovery code" name="recoveryCode" required autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX" />
        <Field label="New password" name="password" type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" hint={`At least ${MIN_PASSWORD_LENGTH} characters. This signs you out on every other device.`} />
        <button className="button" disabled={form.busy}>{form.busy ? "Resetting…" : "Reset password"}</button>
        <Problem text={form.error} />
      </form>
    </Site>
  );
}
