import { useState, type FormEvent } from "react";
import type { SetupReport } from "../../shared/protocol.ts";
import { api } from "./api.ts";
import { Field, Site, useMe } from "./ui.tsx";

interface Line {
  name: string;
  state: "good" | "bad" | "note";
  text: string;
}

/** Sends a small file straight to the storage and reads it back, as an upload and a viewer would. */
async function testStorage(links: NonNullable<SetupReport["links"]>): Promise<Line> {
  const name = "Uploading from this device";
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(60_000));
    const sent = await fetch(links.put, { method: "PUT", body: new Blob([bytes]) });
    if (!sent.ok) return { name, state: "bad", text: `The storage refused the test file (answer ${sent.status}).` };
    const back = new Uint8Array(await (await fetch(links.get, { cache: "no-store" })).arrayBuffer());
    void fetch(links.remove, { method: "DELETE" }).catch(() => {});
    const same = back.length === bytes.length && back.every((b, i) => b === bytes[i]);
    return same ? { name, state: "good", text: "A test file went straight to your bucket and came back intact." } : { name, state: "bad", text: "The test file came back changed." };
  } catch {
    return { name, state: "bad", text: "The storage doesn't accept uploads from this site yet. Wait a minute, then check again. If it still fails, the bucket's sharing (CORS) rule is missing." };
  }
}

/** Connects this device to itself through the relay only. If that works, voice can always fall back to it. */
function testRelay(iceServers: RTCIceServer[]): Promise<boolean> {
  return new Promise((resolve) => {
    const config: RTCConfiguration = { iceServers, iceTransportPolicy: "relay" };
    const [a, b] = [new RTCPeerConnection(config), new RTCPeerConnection(config)];
    const finish = (works: boolean) => {
      clearTimeout(timer);
      a.close();
      b.close();
      resolve(works);
    };
    const timer = setTimeout(() => finish(false), 20_000);
    a.onicecandidate = (e) => void (e.candidate && b.addIceCandidate(e.candidate).catch(() => {}));
    b.onicecandidate = (e) => void (e.candidate && a.addIceCandidate(e.candidate).catch(() => {}));
    b.ondatachannel = () => finish(true);
    a.createDataChannel("check");
    void (async () => {
      await a.setLocalDescription();
      await b.setRemoteDescription(a.localDescription!);
      await b.setLocalDescription();
      await a.setRemoteDescription(b.localDescription!);
    })().catch(() => finish(false));
  });
}

async function run(passcode: string, add: (line: Line) => void) {
  const report = await api<SetupReport>("POST", "/setup", { passcode });
  add({ name: "Server", state: "good", text: "ROOMPLAY is running and knows your passcode." });
  add({ name: report.storage.online ? "Film storage" : "Storage", state: report.storage.ok ? "good" : "bad", text: report.storage.text });
  if (report.links) add(await testStorage(report.links));
  const hasRelay = report.iceServers.some((s) => [s.urls].flat().some((u) => /^turns?:/.test(u)));
  if (!report.relay.ok) add({ name: "Voice relay", state: "bad", text: report.relay.text });
  else if (!hasRelay) add({ name: "Voice relay", state: "note", text: "Not set up. Voice will often fail on mobile data without it." });
  else if (await testRelay(report.iceServers)) add({ name: "Voice relay", state: "good", text: "This device reached it, so voice should work on this network." });
  else add({ name: "Voice relay", state: "bad", text: "This device couldn't get through to the relay. Check the TURN settings first, then try another network." });
}

const WORD = { good: "Works", bad: "Problem", note: "Note" };

export function Check() {
  const { me } = useMe();
  const owner = !!me?.account.owner;
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState("");

  async function start(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const passcode = String(new FormData(e.currentTarget).get("passcode") ?? "");
    setLines([]);
    setError("");
    setFinished(false);
    setBusy(true);
    try {
      await run(passcode, (line) => setLines((all) => [...all, line]));
      setFinished(true);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Something went wrong. Try again.");
    }
    setBusy(false);
  }

  const bad = lines.filter((l) => l.state === "bad").length;
  return (
    <Site account={me === undefined ? undefined : (me?.account ?? null)}>
      <h1>Check the setup</h1>
      <form className="form" onSubmit={(e) => void start(e)}>
        {owner ? <p>You’re signed in as the owner, so no passcode is needed.</p> : <Field label="Host passcode" name="passcode" type="password" required autoComplete="current-password" />}
        <button className="button" disabled={busy}>{busy ? "Checking…" : "Run the check"}</button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
      <ul className="checks" aria-live="polite">
        {lines.map((l) => (
          <li key={l.name} className={l.state}>
            <strong>{l.name}</strong>
            <span>{WORD[l.state]}</span>
            <p>{l.text}</p>
          </li>
        ))}
      </ul>
      {finished && <p>{bad ? "Fix the problems above, then run the check again." : <>Everything needed is working. <a href="/">Open a room</a></>}</p>}
    </Site>
  );
}
