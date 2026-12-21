import type { Member, Signal } from "../../shared/protocol.ts";

interface Peer {
  pc: RTCPeerConnection;
  audio: HTMLAudioElement;
  /** Set-up steps run one after another, in the order they arrive. */
  queue: Promise<void>;
}

/** Enough for clear speech, and light enough for nine others at once. */
const VOICE_BITRATE = 32_000;
const SPEAKING_LEVEL = 0.015;

/**
 * Live voice. Sound goes straight between browsers, encrypted, and never through the ROOMPLAY server.
 * For each pair, the person with the lower id makes the offer, so two offers never cross.
 */
export class Voice {
  joined = false;
  muted = false;
  /** True when there is no microphone: hears others but can't speak. */
  listenOnly = false;
  private stream: MediaStream | null = null;
  private meter: { context: AudioContext; analyser: AnalyserNode } | null = null;
  private peers = new Map<string, Peer>();
  private iceServers: RTCIceServer[] = [];
  private volume = 1;
  private me: string;
  private send: (to: string, signal: Signal) => void;

  constructor(me: string, send: (to: string, signal: Signal) => void) {
    this.me = me;
    this.send = send;
  }

  /**
   * With earphones nothing leaks into the microphone, so the sound clean-up is turned off. That matters on phones:
   * asking for it can switch the whole phone to call mode, which makes the film quiet and muffled.
   */
  async join(iceServers: RTCIceServer[], earphones: boolean) {
    this.iceServers = iceServers;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: !earphones, noiseSuppression: !earphones, autoGainControl: !earphones },
      });
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(this.stream).connect(analyser);
      this.meter = { context, analyser };
    } catch {
      // Blocked, missing, or a page without HTTPS. Listening still works.
      this.listenOnly = true;
    }
    this.joined = true;
  }

  leave() {
    this.joined = this.muted = this.listenOnly = false;
    this.dropPeers();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.meter?.context.close();
    this.meter = null;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  }

  setVolume(volume: number) {
    this.volume = volume;
    for (const { audio } of this.peers.values()) audio.volume = volume;
  }

  /** Makes the connections match who is in voice now. */
  sync(members: Member[]) {
    if (!this.joined) return;
    const others = new Set(members.filter((m) => m.inVoice && m.id !== this.me).map((m) => m.id));
    for (const id of this.peers.keys()) if (!others.has(id)) this.drop(id);
    for (const id of others) if (!this.peers.has(id) && this.offers(id)) this.connect(id);
  }

  receive(from: string, signal: Signal) {
    if (!this.joined) return;
    // The other side offers: a first offer opens a new connection here.
    const peer = this.peers.get(from) ?? (signal.description?.type === "offer" ? this.connect(from) : null);
    if (!peer) return;
    this.step(peer, async () => {
      const { pc } = peer;
      if (signal.restart && this.offers(from)) pc.restartIce();
      if (signal.candidate) await pc.addIceCandidate(signal.candidate).catch(() => {});
      if (!signal.description) return;
      await pc.setRemoteDescription(signal.description);
      if (signal.description.type === "offer") {
        const track = this.stream?.getAudioTracks()[0];
        const line = pc.getTransceivers()[0];
        if (track && line) {
          await line.sender.replaceTrack(track);
          line.direction = "sendrecv";
        }
        await pc.setLocalDescription();
        this.describe(from, pc);
      }
      await this.limitBitrate(pc);
    });
  }

  /** Who is talking at this moment. */
  speaking(): Set<string> {
    const talking = new Set<string>();
    for (const [id, { pc }] of this.peers) {
      const level = pc.getReceivers()[0]?.getSynchronizationSources()[0]?.audioLevel ?? 0;
      if (level > SPEAKING_LEVEL) talking.add(id);
    }
    if (this.meter && !this.muted) {
      const wave = new Float32Array(this.meter.analyser.fftSize);
      this.meter.analyser.getFloatTimeDomainData(wave);
      if (Math.sqrt(wave.reduce((sum, x) => sum + x * x, 0) / wave.length) > SPEAKING_LEVEL) talking.add(this.me);
    }
    return talking;
  }

  /** People whose voice connection isn't working. */
  unreachable(): Set<string> {
    return new Set([...this.peers].filter(([, { pc }]) => pc.connectionState === "failed").map(([id]) => id));
  }

  dropPeers() {
    for (const id of [...this.peers.keys()]) this.drop(id);
  }

  private offers = (other: string) => this.me < other;

  private connect(id: string): Peer {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const audio = new Audio();
    audio.autoplay = true;
    audio.volume = this.volume;
    const peer: Peer = { pc, audio, queue: Promise.resolve() };
    this.peers.set(id, peer);

    pc.onicecandidate = ({ candidate }) => candidate && this.send(id, { candidate: candidate.toJSON() as Signal["candidate"] });
    pc.ontrack = ({ track }) => {
      audio.srcObject = new MediaStream([track]);
      void audio.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState !== "failed") return;
      // Try again gently: the network may have changed, for example from Wi-Fi to mobile data.
      setTimeout(() => {
        if (this.peers.get(id) !== peer || pc.connectionState !== "failed") return;
        if (this.offers(id)) pc.restartIce();
        else this.send(id, { restart: true });
      }, 2_000);
    };
    if (this.offers(id)) {
      pc.onnegotiationneeded = () =>
        this.step(peer, async () => {
          await pc.setLocalDescription();
          this.describe(id, pc);
        });
      const track = this.stream?.getAudioTracks()[0];
      pc.addTransceiver(track ?? "audio", { direction: track ? "sendrecv" : "recvonly" });
    }
    return peer;
  }

  private describe(id: string, pc: RTCPeerConnection) {
    const { type, sdp } = pc.localDescription!;
    if (type === "offer" || type === "answer") this.send(id, { description: { type, sdp } });
  }

  private async limitBitrate(pc: RTCPeerConnection) {
    const sender = pc.getSenders()[0];
    const settings = sender?.getParameters();
    if (!sender?.track || !settings?.encodings?.[0]) return;
    settings.encodings[0].maxBitrate = VOICE_BITRATE;
    await sender.setParameters(settings).catch(() => {});
  }

  private step(peer: Peer, run: () => Promise<void>) {
    peer.queue = peer.queue.then(run).catch((error) => {
      if (peer.pc.signalingState !== "closed") console.warn("Voice set-up step failed:", error);
    });
  }

  private drop(id: string) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    peer.audio.srcObject = null;
  }
}
