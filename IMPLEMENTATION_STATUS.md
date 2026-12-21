# Implementation status

21 December 2026, version 0.1.0. This records Stage 1. Later work is in `STAGE_2_STATUS.md`.

## Requirements

| Requirement | Status |
| --- | --- |
| 2 to 10 people, never more | Built and tested |
| Join by invitation link | Built and tested |
| One person uploads a video (the host or their delegate) | Built and tested |
| Everyone watches in sync | Built and tested |
| Live voice | Built and tested on one machine |
| Playback control by the host or their delegate | Built and tested |
| Video deleted when the room expires | Built and tested |
| No sign-up, payments or paid services | Yes |

## Checks that were run

On Linux with Node.js 22.23 and Google Chrome:

- **Type checks and production builds** for the web app and the server: pass.
- **21 server tests** (`npm test`): pass. They cover entry, roles, capacity, uploads, removal, restart and expiry.
- **Three real browsers, 24 checks:** pass. One was a phone-sized screen, and one had a slow connection (0.25 s delay each way, 4 Mbps). Uploading, playing, seeking, pausing, voice, mute, the remote, refreshing, a server restart, removal and ending all worked. In the final run, people were within 0.06 s of each other.
- **Voice through a TURN relay only**, using a local test relay: pass.
- **Blocked microphone:** the person can still listen.
- **Ten people:** the film stayed within 0.06 s, and all 90 voice links connected, *when tested separately*.

## Failed check

- **Ten people with film and voice together:** the film drifted 2.4 s apart and one voice pair was missing. All ten browsers were sharing a two-core machine that was overloaded about ten times. Tested separately, both passed. It needs a test on ten real devices.

## Not verified

- Windows, including both `.bat` files. They were written but not run.
- A real Cloudflare tunnel, and real distance between people.
- Voice between different real networks, especially mobile data.
- The Cloudflare TURN option, which needs an account.
- Safari, iPhone, Firefox and real Android phones.
- A full-length film. The longest test video was 2 minutes and 27 MB.

## Suggested next work

1. A real evening with two people, to test the list above.
2. Wait for slow viewers automatically.
3. Let the host get back in with the passcode.
4. Subtitles.
