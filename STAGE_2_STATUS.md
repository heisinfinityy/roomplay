# Stage 2 status

21 December 2026, version 0.2.0

## Verdict

**The code is ready for the online, phone-only setup. The infrastructure is not ready until the accounts exist and the setup check passes on a phone.**

## Completed

- Compared the free options (`COST_AND_LIMITS.md`) and chose Render, Tigris and ExpressTURN's relay.
- **Film storage:** phones send films straight to a private bucket in 8 MB parts, and play them through links that expire with the room.
- **Cost guard:** films can never add up to more than 4.5 GB.
- **Restarts:** rooms, seats, roles and the film's position are saved in the bucket and restored.
- **Clean-up:** ending a room deletes its film. If ROOMPLAY is asleep when a room expires, the film goes at the next start, or Tigris deletes it after about two days.
- **Setup check at `/check`:** tests the server, storage, uploading and the voice relay from the phone itself.
- The phone's screen stays on while uploading.
- The PC version still works as before.

## Tests run

On Linux with Node.js 22 and Google Chrome. Tigris was replaced by a stand-in written for this project, which verifies every signature.

| Part | Result |
| --- | --- |
| Link signing matches Amazon's published example (the standard Tigris uses) | Pass |
| 38 server tests, 14 of them for the online version: missing parts, disguised files, free-limit guard, restart, expiry during sleep, storage failures, wrong keys | Pass |
| Two phone-size browsers, 12 checks: setup check, upload with dropped connections, sync, seeking, voice, server restart mid-film, deletion | Pass |
| Clean build and start with Render's settings, and clear messages for missing or wrong settings | Pass |
| Type checks and builds | Pass |

## Failed

- Voice over the public internet can't be tested from the workspace, because its network blocks that traffic. `/check` covers this on your phone.

## Not tested

- The real Tigris, ExpressTURN and Render services.
- Real Android phones and iPhones, and the browsers Safari and Firefox.
- A full-length film. The longest was 2 minutes and 27 MB.
- Ten people with film and voice at once on separate devices.

Tigris's guide describes the browser sharing rule for public buckets and doesn't mention private ones. `/check` shows at once whether it works.

## Known limits of the online version

- A person you remove can't come back, but a film link their browser already has works until the room closes.
- If Render restarts, everyone is disconnected for up to a minute.

## Waiting for you

Steps 1 to 4 in `INFRASTRUCTURE_SETUP.md`: Tigris, ExpressTURN (optional), an empty GitHub repository, and Render.
