import type { SetupReport } from "../shared/protocol.ts";
import type { Config } from "./config.ts";
import { iceServers, relayServers } from "./ice.ts";
import { newToken } from "./security.ts";
import { BucketStorage, type VideoStorage } from "./storage.ts";

const CHECK_SECONDS = 600;

/** Tests what the server can test alone, and hands the browser links to test the rest from its own network. */
export async function setupReport(config: Config, storage: VideoStorage): Promise<SetupReport> {
  const report: SetupReport = {
    storage: { online: false, ok: storage.healthy(), text: storage.healthy() ? "Films are kept on the computer that runs ROOMPLAY." : "The video folder can't be used." },
    links: null,
    relay: { ok: true, text: "" },
    iceServers: await iceServers(config),
  };
  if (storage instanceof BucketStorage) {
    const { bucket } = storage;
    try {
      const key = `check/${newToken(9)}`;
      await bucket.put(key, "roomplay", "text/plain");
      const same = (await bucket.read(key)) === "roomplay";
      await bucket.remove(key);
      if (!same) throw new Error("Film storage gave back something different from what was saved");
      await storage.prepare(config.siteOrigin);
      const test = `check/${newToken(9)}`;
      report.links = { put: bucket.link("PUT", test, CHECK_SECONDS), get: bucket.link("GET", test, CHECK_SECONDS), remove: bucket.link("DELETE", test, CHECK_SECONDS) };
      report.storage = { online: true, ok: true, text: "The server saved, read and deleted a test file in your bucket." };
    } catch (error) {
      report.storage = { online: true, ok: false, text: `${(error as Error).message}. Check the three TIGRIS settings, and that the key's role for this bucket is Editor.` };
    }
  }
  try {
    const relays = await relayServers(config);
    report.relay.text = relays.length ? "The relay service accepted your key." : "";
  } catch (error) {
    report.relay = { ok: false, text: `${(error as Error).message}. Check METERED_DOMAIN and METERED_API_KEY.` };
  }
  return report;
}
