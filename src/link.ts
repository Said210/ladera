// The short way between a phone and the shared screen. When both are on the same network
// they open a data channel straight to each other, without passing through the server and
// without any outside help. The party only carries the introductions. Where that cannot be
// done, or when it breaks, everything goes on through the party.

const FRESH = 350; // ms without an echo before the party has to help out
const PROBE = 2500; // ms between two measurements of the long way
const RETRY = [2000, 6000, 15_000, 40_000];
const OPENING = 8000; // ms to get through before trying again
const DEAD = 5000;
const LONGEST = 5000; // characters

type Loose = Record<string, unknown>;
const isText = (v: unknown, most = LONGEST): v is string => typeof v === 'string' && v.length <= most;
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isDelay = (v: unknown): v is number => Number.isFinite(v) && (v as number) >= 0 && (v as number) < 5000;
const now = () => performance.now();

function open(text: unknown): Loose | null {
  if (!isText(text)) return null;
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Loose) : null;
  } catch {
    return null;
  }
}

/** Only data channels: no sound or picture can be asked for. */
const isSdp = (v: unknown): v is string => isText(v) && v.startsWith('v=0') && !/^m=(?!application )/m.test(v);
const isCandidate = (v: Loose) => isText(v.c, 400) && / typ host( |$)/.test(v.c) && (v.m === null || isText(v.m, 16));

/** Both sides create the same two channels, so neither has to wait for the other to announce them. */
function connect(send: (message: Loose) => void, attempt: number) {
  const pc = new RTCPeerConnection({ iceServers: [] });
  // Late steering is worth nothing, so that one never sends anything twice.
  const lane = pc.createDataChannel('steering', { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 });
  const news = pc.createDataChannel('news', { negotiated: true, id: 1 });
  // Ways to get here are of no use to the other side before it knows who is calling.
  let early: Loose[] | null = [];
  pc.onicecandidate = ({ candidate }) => {
    if (!candidate?.candidate) return;
    const message = { k: 'ice', a: attempt, c: candidate.candidate, m: candidate.sdpMid };
    if (early) early.push(message); else send(message);
  };
  let queue = Promise.resolve();
  return {
    pc, lane, news,
    describe(k: 'offer' | 'answer') {
      send({ k, a: attempt, sdp: pc.localDescription!.sdp });
      early?.forEach(send);
      early = null;
    },
    /** One thing at a time, in order. What goes wrong only means going the long way. */
    then(run: () => Promise<unknown>) { queue = queue.then(run).then(() => {}, () => {}); },
    add(v: Loose) { this.then(() => pc.addIceCandidate({ candidate: v.c as string, sdpMid: v.m as string | null })); },
    close() {
      lane.onmessage = news.onmessage = pc.onicecandidate = null;
      pc.close();
    },
  };
}
type Wire = ReturnType<typeof connect>;

/** The phone's end. */
export class PhoneLink {
  /** One way to the screen in milliseconds, by whichever way is in use. */
  delay = 0;
  private wire: Wire | null = null;
  private attempt = 0;
  private failures = 0;
  private startedAt = 0;
  private nextTry = 0;
  private heardAt = -1e9;
  private echoAt = -1e9;
  private seq = 0;
  private sent = new Float64Array(64);
  private isWanted = false;

  constructor(private signal: (data: string) => void, private onNews: (n: number, v: number) => void) {}

  /** Straight to the screen, and it is answering. */
  get isDirect() { return this.wire?.lane.readyState === 'open' && now() - this.heardAt < FRESH; }

  /** While there is a screen to talk to. Starts afresh when it comes back. */
  want(isWanted: boolean) {
    if (isWanted && !this.isWanted) { this.failures = 0; this.nextTry = 0; }
    if (!isWanted && !this.isDirect) this.drop();
    this.isWanted = isWanted;
  }

  close() {
    this.isWanted = false;
    this.drop();
    this.delay = 0;
  }

  private drop() {
    this.wire?.close();
    this.wire = null;
  }

  /** Several times a second: opens the line, and gives up one that does not answer. */
  check() {
    const t = now();
    if (this.wire) {
      const isOpen = this.wire.lane.readyState === 'open';
      const isDead = isOpen ? t - Math.max(this.heardAt, this.startedAt) > DEAD : t - this.startedAt > OPENING;
      if (isDead || this.wire.pc.connectionState === 'failed') {
        this.drop();
        this.nextTry = t + RETRY[Math.min(this.failures++, RETRY.length - 1)];
      }
    } else if (this.isWanted && t > this.nextTry && typeof RTCPeerConnection === 'function') this.begin();
    if (this.isWanted && !this.isDirect && t - this.echoAt > PROBE) {
      this.echoAt = t;
      this.signal(JSON.stringify({ k: 'probe', n: Math.round(t), d: Math.round(this.delay) }));
    }
  }

  private begin() {
    this.startedAt = now();
    const attempt = ++this.attempt;
    let wire: Wire;
    try { wire = connect((m) => this.signal(JSON.stringify(m)), attempt); } catch { this.nextTry = Infinity; return; }
    this.wire = wire;
    wire.lane.onmessage = ({ data }) => {
      const seq = Number(data);
      if (!isCount(seq) || seq > this.seq || this.seq - seq > 60) return;
      this.heardAt = now();
      this.failures = 0;
      const one = Math.min(2000, (this.heardAt - this.sent[seq % 64]) / 2);
      this.delay += (one - this.delay) * (this.delay ? 0.2 : 1);
    };
    wire.news.onmessage = ({ data }) => {
      let v: unknown = null;
      try { v = JSON.parse(data); } catch { return; }
      if (Array.isArray(v)) this.onNews(v[0], v[1]);
    };
    wire.then(async () => {
      await wire.pc.setLocalDescription(await wire.pc.createOffer());
      wire.describe('offer');
    });
  }

  /** From the screen, through the party. */
  hear(data: string) {
    const m = open(data), { wire } = this;
    if (!m) return;
    if (m.k === 'echo' && isCount(m.n)) {
      const one = (now() - m.n) / 2;
      if (one >= 0 && one < 5000 && !this.isDirect) this.delay += (one - this.delay) * (this.delay ? 0.5 : 1);
    } else if (!wire || m.a !== this.attempt) return;
    else if (m.k === 'answer' && isSdp(m.sdp)) {
      const { sdp } = m;
      wire.then(() => wire.pc.setRemoteDescription({ type: 'answer', sdp }));
    } else if (m.k === 'ice' && isCandidate(m)) wire.add(m);
  }

  /** Sends the steering straight there. False: it has to go through the party as well. */
  steer(steer: number, taps: number) {
    const lane = this.wire?.lane;
    if (lane?.readyState !== 'open') return false;
    if (lane.bufferedAmount < 2000) {
      this.seq++;
      this.sent[this.seq % 64] = now();
      try { lane.send(`${this.seq},${steer},${taps},${Math.round(this.delay)}`); } catch { return false; }
    }
    return this.isDirect;
  }
}

export interface ScreenEvents {
  steer(id: number, steer: number, taps: number): void;
  /** How long it takes from that phone to here, in milliseconds. */
  delay(id: number, ms: number): void;
}

/** The screen's end: one line for every phone that manages to open it. */
export class ScreenLink {
  private wires = new Map<number, { wire: Wire; attempt: number; seq: number; echoAt: number; heardAt: number }>();

  constructor(private signal: (to: number, data: string) => void, private on: ScreenEvents) {}

  isDirect(id: number) { return now() - (this.wires.get(id)?.heardAt ?? -1e9) < FRESH; }

  /** Closes the lines of whoever is not on the list. */
  keep(ids: number[]) {
    for (const [id, { wire }] of this.wires) {
      if (ids.includes(id)) continue;
      wire.close();
      this.wires.delete(id);
    }
  }

  /** False when it has to go through the party. */
  tell(id: number, n: number, v: number) {
    const news = this.wires.get(id)?.wire.news;
    if (news?.readyState !== 'open' || !this.isDirect(id)) return false;
    try { news.send(JSON.stringify([n, v])); } catch { return false; }
    return true;
  }

  hear(id: number, data: string) {
    const m = open(data);
    if (!m) return;
    if (m.k === 'probe' && isCount(m.n)) {
      if (isDelay(m.d) && !this.isDirect(id)) this.on.delay(id, m.d);
      this.signal(id, JSON.stringify({ k: 'echo', n: m.n }));
    } else if (m.k === 'offer' && isCount(m.a) && isSdp(m.sdp)) this.answer(id, m.a, m.sdp);
    else if (m.k === 'ice' && isCandidate(m)) {
      const line = this.wires.get(id);
      if (line?.attempt === m.a) line?.wire.add(m);
    }
  }

  private answer(id: number, attempt: number, sdp: string) {
    if (typeof RTCPeerConnection !== 'function') return;
    this.wires.get(id)?.wire.close();
    this.wires.delete(id);
    let wire: Wire;
    try { wire = connect((m) => this.signal(id, JSON.stringify(m)), attempt); } catch { return; }
    const line = { wire, attempt, seq: 0, echoAt: 0, heardAt: -1e9 };
    this.wires.set(id, line);
    wire.lane.onmessage = ({ data }) => {
      if (!isText(data, 60)) return;
      const [seq, steer, taps, delay] = data.split(',').map(Number);
      if (!isCount(seq) || !Number.isFinite(steer) || Math.abs(steer) > 1 || !isCount(taps) || taps > 1e6) return;
      const t = now();
      line.heardAt = t;
      // The phone learns from this that it is being heard, and how long it takes.
      if (t - line.echoAt > 45 || seq < line.seq) {
        line.echoAt = t;
        try { wire.lane.send(String(seq)); } catch { /* closing */ }
      }
      if (seq <= line.seq) return; // overtaken on the way
      line.seq = seq;
      if (isDelay(delay)) this.on.delay(id, delay);
      this.on.steer(id, steer, taps);
    };
    wire.then(async () => {
      await wire.pc.setRemoteDescription({ type: 'offer', sdp });
      await wire.pc.setLocalDescription(await wire.pc.createAnswer());
      wire.describe('answer');
    });
  }
}
