# ROOMPLAY

A private watch room for 2 to 10 people. One person uploads a video, everyone sees it at the same moment, and you talk while you watch. When the room closes, the video is deleted.

ROOMPLAY can run in two ways. `INFRASTRUCTURE_SETUP.md` has the steps for both.

- **Online (phone only):** it runs on Render, and films are kept in a Tigris bucket. No PC is needed.
- **On your PC:** open `SHARE-WINDOWS.bat`. Your PC must stay on, and films leave from your own internet.

## Accounts

People need an account to open rooms. Anyone can join a room with its invite link, without an account.

- **You, the owner:** tap **Sign up** and type your host passcode as the invite code. That account is the owner's: it can make invite codes, see everyone who signed up, and run the setup check without the passcode.
- **Invite codes:** in **Account**, tap **Make a code** and send its link. Each code works for 1, 5 or 20 people, then stops.
- **Recovery codes:** everyone gets one when they sign up. It is the only way to reset a forgotten password. If someone loses it too, open **Account → People** and make them a new one.
- **Limits:** each account can have 2 rooms open at once (the owner has no limit). All films share the 4.5 GB of free storage.

## Watch together

1. Sign in, give the room a name and tap **Open room**.
2. Tap **Invite**, copy the link and send it. Or type a friend's username: the room then appears in their list, and they come in without the link.
3. Tap **Upload video**. Keep the page on screen until it finishes.
4. Tap **Talk with earphones**, then play. Without earphones, use **Talk on speaker**.

To install it as an app, open the address in Chrome and tap **Install as an app** (or **⋮**, then **Add to Home screen**). On an iPhone, use Safari's **Share**, then **Add to Home Screen**.

**Skipping:** the arrows marked 10 go back or forward ten seconds for everyone. Tapping the film twice on its left or right side does the same.

**Subtitles:** tap **Add subtitles** and choose an `.srt` or `.vtt` file. Everyone sees them, and each person can turn them off with the subtitles button under the film.

There is a chat box under the film. Messages are deleted with the room.

If something doesn't work, open `/check` on your ROOMPLAY address and run the setup check.

## Good to know

- **Video format:** MP4 with H.264 video and AAC sound plays everywhere. MKV files don't work. HEVC (many iPhone recordings) plays on some devices only.
- **Data use:** online, you upload the film once, and each person then downloads it once. On a PC, the film leaves your PC once per guest.
- **Everyone should use earphones.** On speaker, the film leaks into the microphone and others hear an echo, and some phones make the film sound muffled during voice.
- **The remote:** the host always controls playback. Tap a person's seat to give them the remote as well. One person can hold it at a time.
- **On another phone,** sign in and open the room from your list. You get your seat back, host controls included.
- **Privacy:** the address is public, but nobody gets into a room without its invite link or being added by username, and nobody opens a room without an account. Passwords are stored only as scrypt hashes.

## For developers

Needs Node.js 22.18 or newer.

| Command | What it does |
| --- | --- |
| `npm install` | Installs the build tools |
| `npm run dev:server` and `npm run dev:web` | Runs both parts with live reload |
| `npm run check` | Type checks, builds, and runs the server tests |

`server/` holds the API, live connections, storage and room rules. `web/` holds the React app. `shared/protocol.ts` defines every message between them. Architecture and security are in `PROJECT_AUDIT.md`.
