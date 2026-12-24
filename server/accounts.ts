import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { MIN_PASSWORD_LENGTH, USERNAME, type AccountView, type AdminView } from "../shared/protocol.ts";
import type { Config } from "./config.ts";
import { Problem } from "./problem.ts";
import { cleanName, hash, newToken, sameSecret } from "./security.ts";
import type { AccountRow, Store } from "./store.ts";

export const SESSION_COOKIE = "rp_session";
export const SESSION_DAYS = 60;
const DAY = 86_400_000;
/** No 0, O, 1, I or L: easy to read out and type. */
const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function readable(groups: number) {
  const bytes = randomBytes(groups * 4);
  const chars = [...bytes].map((b) => LETTERS[b % LETTERS.length]);
  return Array.from({ length: groups }, (_, i) => chars.slice(i * 4, i * 4 + 4).join("")).join("-");
}
/** What people type back: case, spaces and dashes don't matter. */
const tidy = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => scrypt(password.normalize("NFC"), salt, 32, SCRYPT, (e, key) => (e ? reject(e) : resolve(key))));

/** Passwords are stored only as slow scrypt hashes, so a stolen copy of the data doesn't give them away. */
async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64url")}$${(await derive(password, salt)).toString("base64url")}`;
}
async function checkPassword(password: string, stored: string) {
  const [, salt, key] = stored.split("$");
  const got = await derive(password, Buffer.from(salt ?? "", "base64url"));
  const want = Buffer.from(key ?? "", "base64url");
  return got.length === want.length && timingSafeEqual(got, want);
}
/** Checked against when the username doesn't exist, so the answer takes as long either way. */
const DECOY = hashPassword(newToken());

function cleanUsername(raw: unknown) {
  const username = typeof raw === "string" ? raw.trim().replace(/^@/, "").toLowerCase() : "";
  if (!USERNAME.test(username)) throw new Problem(400, "A username has 3 to 20 letters, numbers, dots or underscores, and starts with a letter or number.");
  return username;
}
function cleanPassword(raw: unknown, username = "") {
  if (typeof raw !== "string" || [...raw].length < MIN_PASSWORD_LENGTH) throw new Problem(400, `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
  if (raw.length > 200) throw new Problem(400, "That password is too long.");
  if (username && raw.toLowerCase().includes(username)) throw new Problem(400, "Your password can't contain your username.");
  return raw;
}
function cleanDisplayName(raw: unknown) {
  const name = cleanName(raw);
  if (!name) throw new Problem(400, "Enter a name of up to 30 characters.");
  return name;
}

export const viewOf = (a: AccountRow): AccountView => ({ username: a.username, name: a.name, owner: a.owner === 1 });

/** Accounts, sign-in sessions and invite codes. */
export class Accounts {
  private store: Store;
  private config: Config;
  constructor(store: Store, config: Config) {
    this.store = store;
    this.config = config;
  }
  private now = () => this.config.now();

  // ---- Sessions ----

  /** A new sign-in. Only the browser gets the token; the database keeps its hash. */
  startSession(account: AccountRow) {
    const token = newToken(32);
    this.store.addSession(hash(token), account.id, this.now() + SESSION_DAYS * DAY);
    return token;
  }
  /** The signed-in account, or null. Sessions used often enough never run out. */
  fromSession(token: string | undefined): { account: AccountRow; renewed: boolean } | null {
    if (!token || token.length > 100) return null;
    const id = hash(token);
    const session = this.store.session(id, this.now());
    const account = session && this.store.account(session.account_id);
    if (!session || !account) return null;
    const renewed = session.expires_at - this.now() < (SESSION_DAYS / 2) * DAY;
    if (renewed) this.store.extendSession(id, this.now() + SESSION_DAYS * DAY);
    return { account, renewed };
  }
  endSession = (token: string | undefined) => token && this.store.deleteSession(hash(token));
  sweep = () => this.store.deleteExpiredSessions(this.now());

  // ---- Getting an account ----

  async signUp(body: { code?: unknown; username?: unknown; name?: unknown; password?: unknown }) {
    const raw = typeof body.code === "string" ? body.code.trim() : "";
    // The host passcode is the owner's own code: it makes accounts that can hand out codes.
    const owner = !!raw && sameSecret(raw, this.config.hostPasscode);
    const code = owner ? null : this.store.code(tidy(raw).replace(/(.{4})(?=.)/g, "$1-"));
    if (!owner && !(code && code.uses_left > 0)) throw new Problem(403, "That invite code isn't valid or has been used up. Ask the person who gave it to you for a new one.");
    const username = cleanUsername(body.username);
    const name = cleanDisplayName(body.name);
    const password = cleanPassword(body.password, username);
    const recovery = readable(4);
    const [passwordHash, recoveryHash] = [await hashPassword(password), hash(tidy(recovery))];
    // Nothing is awaited from here on, so two people can't take the same name or the last use of a code.
    if (this.store.accountByName(username)) throw new Problem(409, "That username is taken. Try another.");
    if (code && !(this.store.code(code.code)!.uses_left > 0)) throw new Problem(403, "That invite code has just been used up.");
    const account: AccountRow = { id: newToken(12), username, name, password_hash: passwordHash, recovery_hash: recoveryHash, owner: owner ? 1 : 0, created_at: this.now() };
    this.store.together(() => {
      this.store.addAccount({ ...account, owner });
      if (code) this.store.useCode(code.code);
    });
    return { account, recovery };
  }

  async signIn(rawUsername: unknown, password: unknown) {
    const username = typeof rawUsername === "string" ? rawUsername.trim().replace(/^@/, "").toLowerCase() : "";
    const account = this.store.accountByName(username);
    const ok = await checkPassword(typeof password === "string" ? password : "", account?.password_hash ?? (await DECOY));
    if (!account || !ok) throw new Problem(401, "That username or password is wrong.");
    return account;
  }

  /** The recovery code sets a new password, and is then replaced by a new one. */
  async recover(rawUsername: unknown, code: unknown, password: unknown) {
    const username = typeof rawUsername === "string" ? rawUsername.trim().replace(/^@/, "").toLowerCase() : "";
    const account = this.store.accountByName(username);
    if (!account || typeof code !== "string" || !sameSecret(hash(tidy(code)), account.recovery_hash)) {
      throw new Problem(401, "That username or recovery code is wrong.");
    }
    const next = await hashPassword(cleanPassword(password, username));
    this.store.setPassword(account.id, next);
    this.store.deleteOtherSessions(account.id, "");
    return { account, recovery: this.newRecovery(account) };
  }

  // ---- Changing an account ----

  async requirePassword(account: AccountRow, password: unknown) {
    if (typeof password !== "string" || !(await checkPassword(password, account.password_hash))) throw new Problem(401, "That password is wrong.");
  }
  rename(account: AccountRow, name: unknown) {
    const clean = cleanDisplayName(name);
    this.store.setAccountName(account.id, clean);
    return clean;
  }
  async changePassword(account: AccountRow, current: unknown, next: unknown, keepSession: string | undefined) {
    await this.requirePassword(account, current);
    this.store.setPassword(account.id, await hashPassword(cleanPassword(next, account.username)));
    // Anyone else signed in with the old password is signed out.
    this.store.deleteOtherSessions(account.id, keepSession ? hash(keepSession) : "");
  }
  newRecovery(account: AccountRow) {
    const recovery = readable(4);
    this.store.setRecovery(account.id, hash(tidy(recovery)));
    return recovery;
  }

  byUsername(raw: unknown) {
    const account = this.store.accountByName(typeof raw === "string" ? raw.trim().replace(/^@/, "").toLowerCase() : "");
    if (!account) throw new Problem(404, "Nobody has that username. Check the spelling.");
    return account;
  }

  // ---- For the owner ----

  requireOwner(account: AccountRow) {
    if (account.owner !== 1) throw new Problem(403, "Only the owner of this ROOMPLAY can do that.");
  }
  makeCode(uses: unknown) {
    if (typeof uses !== "number" || !Number.isInteger(uses) || uses < 1 || uses > 100) throw new Problem(400, "A code can be used 1 to 100 times.");
    const code = readable(2);
    this.store.addCode(code, uses, this.now());
    return code;
  }
  deleteCode(code: string) {
    this.store.deleteCode(code);
  }
  adminView(): AdminView {
    return {
      codes: this.store.codes().filter((c) => c.uses_left > 0).map((c) => ({ code: c.code, usesLeft: c.uses_left, used: c.used, createdAt: c.created_at })),
      accounts: this.store.accounts().map((a) => ({
        username: a.username, name: a.name, owner: a.owner === 1, createdAt: a.created_at, rooms: this.store.countOwnedRooms(a.id, this.now()),
      })),
    };
  }
}
