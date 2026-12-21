import type { Config } from "./config.ts";

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

async function ask(service: string, url: string, init: RequestInit = {}): Promise<IceServer[]> {
  // Errors name the service only: the address can contain a key.
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(8_000) }).catch(() => {
    throw new Error(`${service} could not be reached`);
  });
  if (!res.ok) throw new Error(`${service} refused the key (answer ${res.status})`);
  const body = (await res.json()) as IceServer[] | { iceServers?: IceServer | IceServer[] };
  const found = Array.isArray(body) ? body : (body.iceServers ?? []);
  return Array.isArray(found) ? found : [found];
}

/** Relay servers from whichever service is set up. The keys stay here; browsers only get the relay login. */
export async function relayServers(config: Config): Promise<IceServer[]> {
  const { turn, meteredTurn, cloudflareTurn } = config;
  const lists = await Promise.all([
    turn ? [turn] : [],
    meteredTurn ? ask("Metered", `https://${meteredTurn.domain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredTurn.apiKey)}`) : [],
    cloudflareTurn
      ? ask("Cloudflare", `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cloudflareTurn.keyId)}/credentials/generate-ice-servers`, {
          method: "POST",
          headers: { Authorization: `Bearer ${cloudflareTurn.apiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ttl: 86_400 }),
        })
      : [],
  ]);
  return lists.flat();
}

/** Servers that help two browsers reach each other for voice. Only room members can ask for these. */
export async function iceServers(config: Config): Promise<IceServer[]> {
  const direct: IceServer[] = config.stunUrls.length ? [{ urls: config.stunUrls }] : [];
  try {
    return [...direct, ...(await relayServers(config))];
  } catch (error) {
    // Voice may still connect directly, so this is not fatal.
    console.error(`Voice relay not available: ${(error as Error).message}`);
    return direct;
  }
}
