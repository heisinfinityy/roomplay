# Cost and limits

Checked on 21 December 2026, on the providers' own pages unless marked †. Free plans change, so check again before relying on one.

**Kinds:** *Permanent* has no quota to run out. *Allowance* is free every month up to a limit. *Trial* ends, so it is not a free solution. *Paid* needs money or a payment step.

## Result

ROOMPLAY can run for **0 naira in service fees**, with no payment card. **Chosen: Render, Tigris and ExpressTURN's relay**, so that phones alone are enough. Running it on a PC still works. The tables mark that option as "PC".

| What limits you online | Free allowance | In practice |
| --- | --- | --- |
| Film storage | 5 GB at once | ROOMPLAY stops at 4.5 GB: about three 1.5 GB films in open rooms |
| Tigris writes | 10,000 a month | About 300 to 400 per film evening, so about 25 evenings |
| Render traffic | 5 GB a month | Pages and messages only, well under 1 MB per visit |
| Render hours | 750 a month | Enough for one service all month |
| Voice relay | 1 TB a month, by the provider's own claim | Far more than voice needs |

The film evening figures are estimates from the app's own request counts.

## Database

| Service | Kind | Free limits | Card | Sleeps, pauses or deletes | Suits 2 / 10 people |
| --- | --- | --- | --- | --- | --- |
| **SQLite, saved to the bucket when online (chosen)** | Permanent | Your disk | No | Never | Yes / Yes |
| Supabase PostgreSQL | Allowance | 500 MB, 5 GB traffic, 200 live connections, 2 projects [1] | Not confirmed | Paused after 1 week without use | Yes / Yes |
| Neon PostgreSQL | Allowance | 1 GB, 100 compute hours, 5 GB traffic [2] | No | Sleeps after 5 minutes, wakes by itself. Stops until next month at the limit | Yes / Yes |

A room record is a few kilobytes. An online database would add an account and a point of failure, with no gain.

## Video storage

| Service | Kind | Free limits | Card | Main catch | Suits 2 / 10 people |
| --- | --- | --- | --- | --- | --- |
| Your PC's disk (PC) | Permanent | Your disk. ROOMPLAY accepts up to 4 GB per film | No | Your upload speed (below) | Yes / Small files only |
| **Tigris (chosen)** | Allowance | 5 GB, free downloads, 10,000 writes and 100,000 reads [3] | Not to start | More storage is billed at $0.02 per GB | Yes / Yes |
| Cloudflare R2 | Allowance, but starts with a **subscription checkout** [4] | 10 GB, free downloads | Usually asked for † | **Bills** beyond the allowance | Yes / Yes |
| Backblaze B2 | Allowance | 10 GB. Free downloads are 3 times your *average* stored over the month [5] | Not to sign up | A film kept for 6 hours barely counts in that average, so almost every download is charged ($0.01 per GB) | No / No |
| Neon Object Storage | Allowance | 5 GB, 5 GB traffic [2] | No | One or two films a month | Barely / No |
| Supabase Storage | Allowance | 1 GB in total, **50 MB per file** [1] | Not confirmed | Films don't fit | No / No |

R2's allowance would be enough in size. It was rejected because you must subscribe through a checkout and it can bill you.

## Running the server and live connections

| Service | Kind | Free limits | Card | Main catch | Suits 2 / 10 people |
| --- | --- | --- | --- | --- | --- |
| Your PC and a Cloudflare quick tunnel (PC) | Permanent, no promises | 200 requests at once [6] | No | No uptime guarantee; new address each start; video terms (below) | Yes / Small files only |
| **Render free web service (chosen)** | Allowance | 512 MB memory, 750 hours, **5 GB traffic** [7] | No | Sleeps after 15 quiet minutes and loses its files. Suspended at the limit; with a card, billed $0.15 per GB | Yes / Yes, because films are stored elsewhere |
| Koyeb | Paid step | One small server | **$29 hold on a card** † [8] | | No |
| Railway | Trial | $5 once, then $1 a month of use † [9] | Not for the trial | Can't stay on all month | No |
| Fly.io | Trial | 2 hours of running time or 7 days † [9] | Yes, after | | No |

**Socket.IO:** ROOMPLAY uses plain WebSockets instead, and they already reconnect by themselves. Socket.IO would add weight without a benefit.

**Redis: not needed.** It lets several servers share live messages. ROOMPLAY has one server and at most 10 people per room, so its own memory does the job. In testing the server peaked at about 71 MB.

## Voice

| Service | Kind | Free limits | Card | Main catch | Suits 2 / 10 people |
| --- | --- | --- | --- | --- | --- |
| **Direct between browsers (chosen)** | Permanent | None | No | Some networks block it | Yes / Yes |
| **ExpressTURN (chosen as backup)** | Allowance | 1 TB a month [15] | No, by its own site. Not yet confirmed at sign-up | Small provider, one fixed login | Yes / Yes |
| Metered Open Relay | Allowance | 20 GB a month [10] | **Asked for one at sign-up**, although its site says no | Its terms say it can go down without notice | Yes / Occasionally |
| LiveKit Cloud | Allowance | 5,000 person-minutes, 50 GB, 100 connections [11] | No | Stops at the limit | About 20 evenings / 4 evenings of 2 hours |
| Cloudflare TURN | Allowance | 1,000 GB [12] | **Yes**, users report † | **Bills $0.05 per GB** after that, if billing is set up | Yes / Yes |
| Running your own relay at home | Permanent | Your internet | No | Needs a public address, which home and mobile connections often lack | No / No |

## Website hosting

ROOMPLAY's own server delivers its pages, so no host is needed. Cloudflare Pages (25 MB per file) and Vercel Hobby (personal use only) are free, but neither would run the ROOMPLAY server as it is.

## Your internet, when running on a PC

Each guest receives the film from your PC as it plays. If you watch at `localhost` on the same PC, your own copy costs nothing.

| Two-hour film | Upload needed for 1 guest | For 9 guests |
| --- | --- | --- |
| 0.7 GB | 0.8 Mbps | 7 Mbps |
| 1.5 GB | 1.7 Mbps | 15 Mbps |
| 3 GB | 3.3 Mbps | 30 Mbps |

Aim for about 1.5 times these figures.

## Potential costs

- **Data bundles, online.** For a 1.5 GB film you use about 3 GB: 1.5 GB to upload and 1.5 GB to watch. Your friend uses 1.5 GB.
- **Data bundles, on a PC.** You use about 1.5 GB for each guest, and each guest uses 1.5 GB.
- **Service fees: none**, as long as you never add a card to ExpressTURN, Cloudflare, Render or Tigris.

## Known risks

1. **Tigris without a card.** Its page doesn't say what happens beyond the free amount if no card is added. ROOMPLAY's own 4.5 GB stop keeps you below it. It does not count requests.
2. **Render sleeps** after 15 quiet minutes. The next visit takes about a minute, and rooms are restored. It may also restart at any time: a film then pauses, and carries on from the same place.
3. **Cloudflare's video rule (PC only).** Its terms ask free-plan customers to use a paid product for video, and let it limit access [13]. It isn't clear how this applies to a private quick tunnel. Backup: Tailscale, free for up to 6 users [14], but your friend must install it.
4. (PC only) Power or internet loss at your home stops the room. Rooms and videos survive a restart, but the public address changes, so send a new link.
5. Any free service can change its terms.

## Sources

1. supabase.com/pricing
2. neon.com/faqs/free-plan-limits-and-quotas, neon.com/guides/neon-vs-supabase-free-plan
3. tigrisdata.com/pricing.md, tigrisdata.com/docs/pricing
4. developers.cloudflare.com/r2/get-started, developers.cloudflare.com/r2/pricing. Card: † dev.to/yeagoo
5. backblaze.com/cloud-storage/pricing. Card: backblaze.com/blog/free-isnt-always-free-a-guide-to-free-cloud-tiers
6. developers.cloudflare.com/tunnel/get-started/quick-tunnels
7. render.com/docs/free, render.com/docs/outbound-bandwidth, render.com/pricing.md
8. † snapdeploy.dev/state-of-free-hosting (a competitor's page)
9. † flaviocopes.com/hosting-free-tiers
10. metered.ca/tools/openrelay, metered.ca/tools/openrelay/webrtc-signaling-server
11. livekit.com/pricing.md, docs.livekit.io/deploy/admin/quotas-and-limits
12. developers.cloudflare.com/realtime/turn/faq
13. cloudflare.com/service-specific-terms-application-services
14. tailscale.com/pricing
15. blog.expressturn.com/stun-and-turn-the-basics-of-webrtc-connectivity
