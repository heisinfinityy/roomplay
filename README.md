# ROOMPLAY

A private watch room for 2 to 10 people. One person uploads a video, everyone sees it at the same moment, and you talk while you watch. When the room closes, the video is deleted.

ROOMPLAY can run in two ways. `INFRASTRUCTURE_SETUP.md` has the steps for both.

- **Online (phone only):** it runs on Render, and films are kept in a Tigris bucket. No PC is needed.
- **On your PC:** open `SHARE-WINDOWS.bat`. Your PC must stay on, and films leave from your own internet.

## Watch together

1. Open your ROOMPLAY address, enter your name and the host passcode, and open a room.
2. Tap **Invite**, copy the link and send it.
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
- **Use the same browser you opened the room with.** That browser is what proves you are the host.
- **Privacy:** the address is public, but nobody gets into a room without its invite link, and nobody opens a room without your passcode.

## For developers

Needs Node.js 22.18 or newer.

| Command | What it does |
| --- | --- |
| `npm install` | Installs the build tools |
| `npm run dev:server` and `npm run dev:web` | Runs both parts with live reload |
| `npm run check` | Type checks, builds, and runs the server tests |

`server/` holds the API, live connections, storage and room rules. `web/` holds the React app. `shared/protocol.ts` defines every message between them. Architecture and security are in `PROJECT_AUDIT.md`.
