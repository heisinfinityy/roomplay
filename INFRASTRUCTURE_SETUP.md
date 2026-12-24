# Infrastructure setup

## Selected: online, phone only

```
  Phones  <-- pages, live connection -->  Render: ROOMPLAY (free web service)
  Phones  <-- films, directly -------->  Tigris: private bucket (free 5 GB)
  Phones  <-- voice ------------------>  each other, or through a relay
```

Films never pass through Render, whose free plan has only 5 GB of traffic a month. Rooms are saved in the bucket too, because Render erases its disk whenever it sleeps.

### 1. Tigris (films)

1. Sign up at https://console.storage.dev. Don't add a card.
2. Create a bucket: any name in small letters, numbers and dashes, such as `roomplay-films-482`. Access **private**, tier **Standard**. Leave **snapshots off**, because automatic deletion doesn't work with them.
3. Open **Access Keys** and create a key. Give it the role **Editor** for that bucket only.
4. Keep the page open, or save both values in a password manager. The secret is shown once.

### 2. ExpressTURN (voice relay, optional)

Voice often fails on mobile data without a relay. Everything else works without one, so this can wait.

1. Sign up at https://www.expressturn.com and choose the **free** plan. If it demands a card, skip this step.
2. Copy the server address, username and password it shows.

Metered was the first choice, but its sign-up asked for a card on 21 December 2026.

### 3. GitHub (code)

Create an empty **private** repository named `roomplay` at https://github.com/new. The code is then pushed to its `main` branch.

### 4. Render (server)

1. Sign up at https://dashboard.render.com with GitHub. Don't add a card.
2. Choose **New**, then **Web Service**, and pick the `roomplay` repository.
3. Settings:

| Setting | Value |
| --- | --- |
| Language | Node |
| Branch | `main` |
| Region | Frankfurt (nearest to Nigeria) |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm start` |
| Instance type | **Free** |
| Health check path (under Advanced) | `/api/health` |

4. Environment variables:

| Name | Value | Secret |
| --- | --- | --- |
| `HOST_PASSCODE` | A long passcode you invent, 12 characters or more | **Yes** |
| `TIGRIS_BUCKET` | Your bucket's name | No |
| `TIGRIS_ACCESS_KEY_ID` | Starts with `tid_` | No |
| `TIGRIS_SECRET_ACCESS_KEY` | Starts with `tsec_` | **Yes** |
| `TURN_URLS` | `turn:` followed by the server address, such as `turn:relay1.expressturn.com:3478` | No |
| `TURN_USERNAME` | The username from step 2 | No |
| `TURN_CREDENTIAL` | The password from step 2 | **Yes** |

Leave out all three `TURN` lines if you skipped step 2.

5. Create the service. When it is live, open `https://YOUR-NAME.onrender.com/check` and run the check with your passcode. Then tap **Sign up** on the home page and use the passcode as the invite code: that makes your owner account.

If the deploy fails, its log ends with a line starting "ROOMPLAY can't start", which names the setting to fix.

Type secrets only into Render. Never put them in a chat, a screenshot or GitHub. None of them ever reaches the web pages.

ROOMPLAY sets the bucket's two rules itself: only your ROOMPLAY address may send films (CORS), and films older than two days are deleted.

---

# The other way: on your own PC

## Architecture

```
  Your PC                                             Guests
  ROOMPLAY (one program)
    web pages, API, live connections  <-- tunnel -->  browser
    SQLite database (data/roomplay.db)
    videos (data/videos/)
  Your browser at localhost           <-- voice --->  browser
                                          (direct, or through a relay if blocked)
```

| Need | Selected | Account |
| --- | --- | --- |
| Database, video storage, live connections, web pages | ROOMPLAY itself, on your PC | None |
| Public address | Cloudflare quick tunnel | None |
| Voice | Direct between browsers | None |
| Voice backup | ExpressTURN | **One free account, optional** |

Not used: Supabase, Cloudflare R2, Socket.IO, Redis, LiveKit, separate web hosting. Reasons are in `COST_AND_LIMITS.md`.

## Setup

1. **Node.js.** Install the LTS version from https://nodejs.org.
2. **cloudflared.** Open Command Prompt and run `winget install --id Cloudflare.cloudflared`.
3. **Check.** Open `CHECK-WINDOWS.bat`. It tests the database, storage, live connection, clean-up and voice network on your PC. It never touches real rooms and prints no passwords.
4. **Voice relay.** Do this only if the check says your network blocks direct voice, or voice fails with your friend.
   1. Get a server address, username and password from ExpressTURN, as in step 2 of the online setup.
   2. In the ROOMPLAY folder, copy `.env.example`, name the copy `.env`, and open it in Notepad. Fill in `TURN_URLS`, `TURN_USERNAME` and `TURN_CREDENTIAL`, and remove the `#` in front of all three. Make sure it wasn't saved as `.env.txt`.
   3. Open `CHECK-WINDOWS.bat` again. It should say `OK  Voice relay`.
5. **Use it.** `SHARE-WINDOWS.bat` starts ROOMPLAY with a public address. `START-WINDOWS.bat` runs it on your PC only.

Never paste keys into a chat, a screenshot or Git.

## Environment variables

All are optional and go in the `.env` file next to the `.bat` files. The server reads them; none is ever built into the web pages. `.gitignore` keeps `.env` and `data/` out of Git.

| Name | Secret | Purpose |
| --- | --- | --- |
| `METERED_DOMAIN` | No | Your Metered address |
| `METERED_API_KEY` | **Yes** | Fetches relay logins |
| `HOST_PASSCODE` | **Yes** | Your own passcode: sign up with it to get the owner's account. Otherwise one is made in `data/host-passcode.txt` |
| `TURN_URLS`, `TURN_USERNAME` | No | Any other relay |
| `TURN_CREDENTIAL` | **Yes** | Password for that relay |
| `CLOUDFLARE_TURN_KEY_ID` | No | Cloudflare relay, not recommended: it can bill |
| `CLOUDFLARE_TURN_API_TOKEN` | **Yes** | The same |
| `STUN_URLS` | No | Servers that help direct voice connect |
| `PORT`, `DATA_DIR`, `MAX_UPLOAD_MB`, `MAX_ROOM_HOURS`, `ROOMS_PER_ACCOUNT` | No | Basic settings |
| `HOST`, `TRUST_PROXY` | No | Only for hosting elsewhere |

Browsers do receive a relay *login*, because they connect to the relay themselves. Only people inside a room can get it.

**CORS** is not needed: pages, API and videos share one address, and requests from other sites are refused.

## Health checks

- `/check` on your ROOMPLAY address tests the server, storage, uploading and the voice relay from the phone you are holding.
- `/api/health` answers `{"ok":true,"database":true,"storage":true}`, or status 503 if a part fails.
- `CHECK-WINDOWS.bat` (or `npm run check:setup`) runs the full check.

## Integration status

See `STAGE_2_STATUS.md`.
