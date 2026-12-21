# Project audit

21 December 2026. No starter code was available, so ROOMPLAY was written from scratch from the product requirements. This describes the new code and the results of checking it.

## Architecture

One Node.js process does everything. On a PC it needs no outside account. Version 0.2 can also run online with films in a bucket.

| Part | Where | How it works |
| --- | --- | --- |
| Web app | `web/` | React 19 and TypeScript, built by Vite into static files |
| API | `server/app.ts` | Express 5, under `/api` |
| Live connection | `server/app.ts`, `web/src/connection.ts` | WebSocket, one per person. Every change sends the full room state |
| Room rules | `server/rooms.ts` | The only place that decides who may do what |
| Database | `server/store.ts` | SQLite, built into Node.js. Tables: `rooms`, `members`, `videos` |
| Video storage | `server/storage.ts`, `server/uploads.ts` | On a PC: files in `data/videos/`. Online: a private bucket (`server/bucket.ts`), reached directly by browsers through signed links. Both take 8 MB pieces that can resume |
| Saved rooms (online) | `server/backup.ts` | A copy of all rooms in the bucket, because free hosts erase their disk |
| Sync | `web/src/sync.ts` | Browsers estimate the server's clock and follow one shared position |
| Voice | `web/src/voice.ts` | WebRTC, straight between browsers. The server only passes on set-up messages |

Clean-up runs every 30 seconds and at start. It closes expired rooms and deletes any video file that no room owns.

## Security decisions

| Risk | What was done |
| --- | --- |
| Host credential exposure | It exists only in an HttpOnly, SameSite=Strict cookie, limited to that room. Page scripts can't read it, and no response contains it. The database keeps only a hash |
| Role checks | The server checks every action against the database, so taking the remote back works at once. Hidden buttons are never the protection |
| Admission | An unguessable 128-bit invite key, kept after `#` in the link so that it never reaches server logs. Ten seats, counted and filled in one step |
| Removed people | Their connection and any video download are cut, their cookie stops working, and the invite link changes |
| Strangers finding the site | Opening a room needs the host passcode. Tries are limited per address |
| Harmful uploads | The type is read from the file's own bytes. Size, piece size and free disk space are checked. Stored names are random |
| Other websites | Origin checks on all changes and live connections, a strict content security policy, and no framing |
| Exposure of the computer | The server listens only on the computer itself unless told otherwise |

## Defects found while checking, all repaired

1. Stopping the server while people were connected crashed it. The shutdown now ignores late disconnects.
2. If a replacement video didn't fit on the disk, others still saw the deleted one. They are now told at once.
3. The voice button was below the visible area on laptop screens, and names were cut off on phones.

## Remaining problems

- **Removed people (online only):** a film link their browser already has works until the room closes.
- **Host recovery:** if the host clears their cookies or changes browser, they can't become host of that room again.
- **Slow viewers:** someone whose connection can't keep up will skip forward to rejoin. The room does not wait for them, although their seat shows "Loading…".
- **HEVC video:** the check before uploading only proves that the *uploader's* device can play the file.
- **Forged voice identity:** voice is encrypted, but browsers trust the server to introduce them to each other. Fine when you run the server yourself.
- **Database module:** Node.js 22 labels its built-in SQLite experimental. ROOMPLAY also started correctly on versions 24 and 26.
