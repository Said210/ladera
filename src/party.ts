// The line to the server for a race between friends: one WebSocket per party, opened only
// when somebody asks for one. Nothing that arrives is used before checking its shape, and
// a lost connection comes back by itself. No interface in here.
//
// There are two kinds of party. In "phones" everybody skis on their own phone. In "tv" one
// shared screen runs the race, and the phones only send it their steering.
import { newUuid } from './board';
import { isName, isUuid } from './scores';

export const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
export const EMOTES = 8;
export const MAX_PLAYERS = 8;
const EMOTE_GAP = 560; // ms. The server drops anything closer than 500
const BEAT = 4000; // ms between heartbeats
const SILENCE = 9000; // ms without a word before giving the line up for lost
const RETRY = [300, 1000, 2000, 4000, 8000, 12000];
const JOIN_TIME = 8000;

export type Kind = 'phones' | 'tv';
export interface Player { id: number; name: string }
export interface Race { round: number; seed: number; length: number; startsAt: number; racers: Player[] }
export interface Result { place: number; id: number; name: string; time: number | null; distance: number }
/** s, x, height, heading, speed, state, progress */
export type Position = [number, number, number, number, number, number, number];
/** What the screen reports at the end: id, milliseconds or null, metres. */
export type Row = [number, number | null, number];
export type Trouble = 'unknown' | 'full' | 'offline' | 'busy' | 'elsewhere' | 'name' | 'ended' | 'screen';

export interface PartyEvents {
  room(): void;
  race(race: Race): void;
  position(id: number, p: Position): void;
  emote(id: number, emote: number): void;
  finish(id: number, place: number, time: number): void;
  over(round: number, results: Result[]): void;
  /** The last attempt to start was turned down: nobody to race against, or no screen. */
  refused(why: 'alone' | 'no_screen'): void;
  /** A phone steers. Only the screen hears this. */
  steer(id: number, steer: number, taps: number): void;
  /** News from the screen to this phone. */
  tell(n: number, v: number): void;
  /** For the direct line between a phone and the screen. id: which phone, null for the screen. */
  signal(id: number | null, data: string): void;
  /** The line was lost, or is back. */
  line(isUp: boolean): void;
  /** It cannot go on. The party has already been left. */
  trouble(what: Trouble): void;
}

// --- Checks ------------------------------------------------------------------

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);
const isWhole = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const isId = (v: unknown): v is number => isWhole(v, 0, MAX_PLAYERS - 1);
const RANGES = [[0, 1500], [-100, 100], [-100, 100], [-7, 7], [0, 100], [0, 20], [0, 1]];
export const isCode = (v: unknown): v is string => typeof v === 'string' && new RegExp(`^[${CODE_LETTERS}]{4}$`).test(v);

const isPosition = (v: unknown): v is Position =>
  Array.isArray(v) && v.length === RANGES.length && v.every((n, i) => Number.isFinite(n) && n >= RANGES[i][0] && n <= RANGES[i][1]);

function readPlayers(v: unknown): Player[] | null {
  if (!Array.isArray(v) || v.length > MAX_PLAYERS) return null;
  const list: Player[] = [];
  for (const p of v) {
    if (!isObject(p) || !isId(p.id) || !isName(p.name) || list.some((other) => other.id === p.id)) return null;
    list.push({ id: p.id, name: p.name });
  }
  return list;
}

function readResults(v: unknown): Result[] | null {
  if (!Array.isArray(v) || v.length > MAX_PLAYERS) return null;
  const list: Result[] = [];
  for (const r of v) {
    if (!isObject(r) || !isWhole(r.place, 1, MAX_PLAYERS) || !isId(r.id) || !isName(r.name) || !isWhole(r.distance, 0, 1500)) return null;
    if (r.time !== null && !isWhole(r.time, 0, 3.6e6)) return null;
    list.push({ place: r.place, id: r.id, name: r.name, time: r.time as number | null, distance: r.distance });
  }
  return list.sort((a, b) => a.place - b.place);
}

// --- Memory of this visit ----------------------------------------------------

const visit = {
  get(key: string) { try { return sessionStorage.getItem(`ladera:${key}`); } catch { return null; } },
  set(key: string, value: string | null) {
    try {
      if (value === null) sessionStorage.removeItem(`ladera:${key}`);
      else sessionStorage.setItem(`ladera:${key}`, value);
    } catch { /* private mode */ }
  },
};
let spareKey: string | null = null;
/** Gets the same place back after a cut or a reload. Only the server ever sees it. */
function visitKey() {
  const known = visit.get('key') ?? spareKey;
  if (isUuid(known)) return known;
  spareKey = newUuid();
  visit.set('key', spareKey);
  return spareKey;
}

/** The party this screen shows. It outlives the page, because the phones are still in it. */
export interface Screen { code: string; key: string; at: number }
export function savedScreen(): Screen | null {
  let v: unknown = null;
  try { v = JSON.parse(localStorage.getItem('ladera:screen') ?? 'null'); } catch { /* private mode */ }
  if (!isObject(v) || !isCode(v.code) || !isUuid(v.key) || !isWhole(v.at, 0, Number.MAX_SAFE_INTEGER)) return null;
  return Date.now() - v.at < 15 * 60_000 ? { code: v.code, key: v.key, at: v.at } : null;
}
export function keepScreen(screen: Screen | null) {
  try {
    if (screen) localStorage.setItem('ladera:screen', JSON.stringify(screen));
    else localStorage.removeItem('ladera:screen');
  } catch { /* private mode */ }
}
/** This very page was showing a party, and was reloaded. */
export const isScreenTab = () => visit.get('screen') === '1';
export const markScreenTab = (isOn: boolean) => visit.set('screen', isOn ? '1' : null);

/** Where everybody was, so that the race can go on after the screen loses the page. */
export interface ScreenRace { code: string; race: Race; clock: number; rows: [id: number, s: number, time: number | null][] }
export const keepScreenRace = (v: ScreenRace | null) => visit.set('screenrace', v && JSON.stringify(v));
export function savedScreenRace(code: string, round: number): ScreenRace | null {
  let v: unknown = null;
  try { v = JSON.parse(visit.get('screenrace') ?? 'null'); } catch { return null; }
  if (!isObject(v) || v.code !== code || !isObject(v.race) || v.race.round !== round || !Array.isArray(v.rows)) return null;
  const { race, rows, clock } = v as unknown as ScreenRace;
  if (!readPlayers(race.racers) || !isWhole(race.seed, 0, 0x7fffffff) || race.length !== 1000 || !Number.isFinite(clock)) return null;
  if (!rows.every((r) => Array.isArray(r) && isId(r[0]) && Number.isFinite(r[1]) && (r[2] === null || isWhole(r[2], 0, 3.6e6)))) return null;
  return { code, race, rows, clock };
}

/** A phone tells the screen what it goes down on, by the way that the two use to find each other. */
export const ON_SKIS = '{"k":"skis"}', ON_SNOWBOARD = '{"k":"snowboard"}';

/** What the screen tells a phone, and what comes with it. */
export const News = {
  Fell: 0, Up: 1, /** place */ Place: 2, /** milliseconds */ Finish: 3, /** how hard, 0..1 */ Land: 4,
  /** Left behind and brought back to the rear of the group. */ Back: 5,
  /** metres */ Way: 6, /** 1: stopped, 0: on again */ Pause: 7, /** seconds to go */ Count: 8,
} as const;

/** Asks for a new party. */
export async function openParty(kind: Kind = 'phones'): Promise<string | Trouble> {
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), JOIN_TIME);
  try {
    const response = await fetch(`/api/parties${kind === 'tv' ? '?kind=tv' : ''}`, { method: 'POST', credentials: 'omit', cache: 'no-store', signal: abort.signal });
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 201 && isObject(body) && isCode(body.code)) return body.code;
    return response.status === 429 || response.status === 503 ? 'busy' : 'offline';
  } catch {
    return 'offline';
  } finally {
    clearTimeout(timer);
  }
}

/** A handshake says no without saying why, so this finds out. */
async function whyNot(code: string): Promise<Trouble> {
  try {
    const { status } = await fetch(`/api/parties/${code}`, { credentials: 'omit', cache: 'no-store' });
    // 426: the server is there and would talk, so what is missing is the party.
    return status === 426 || status === 404 ? 'unknown' : status === 429 ? 'busy' : 'offline';
  } catch {
    return 'offline';
  }
}

export class Party {
  code: string | null = null;
  kind: Kind = 'phones';
  /** This page is the shared screen, not a player. */
  isScreen = false;
  /** The shared screen is connected. */
  hasScreen = false;
  phase: 'lobby' | 'race' = 'lobby';
  round = 0;
  you = -1;
  host: number | null = null;
  players: Player[] = [];

  private name = '';
  private key = '';
  private socket: WebSocket | null = null;
  private isIn = false; // the server has said who we are on this connection
  private hasBeenIn = false;
  private isDown = false;
  private failures = 0;
  private heardAt = 0;
  private pingAt = 0;
  private delay = 0; // ms, one way
  private emotedAt = -1e9;
  private retry = 0;
  private beat = 0;

  constructor(private on: PartyEvents) {
    // Coming back from another app: do not wait to find out that the line is dead.
    const back = () => { if (!document.hidden && this.code) this.wake(); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('pageshow', back);
    // Browsers may keep a page that was left, with its line open: the others would go on seeing it.
    window.addEventListener('pagehide', () => {
      if (!this.code) return;
      clearTimeout(this.retry);
      this.drop();
      this.isDown = true;
    });
    window.addEventListener('online', back);
  }

  get isHost() { return this.isScreen || (this.host !== null && this.host === this.you); }
  /** Said hello and got an answer, and the line is still up. */
  get isOpen() { return this.isIn; }

  // --- What the player does --------------------------------------------------

  join(code: string, name: string) {
    this.leave();
    this.code = code;
    this.name = name;
    this.key = visitKey();
    this.open();
  }

  /** As the shared screen of a "tv" party. The key is what lets it come back. */
  joinAsScreen(code: string, key: string) {
    this.leave();
    this.code = code;
    this.key = key;
    this.kind = 'tv';
    this.isScreen = true;
    this.open();
  }

  private open() {
    this.beat = window.setInterval(() => this.check(), 1000);
    this.connect();
  }

  leave() {
    clearTimeout(this.retry);
    clearInterval(this.beat);
    this.code = null;
    this.drop();
    this.phase = 'lobby';
    this.kind = 'phones';
    this.isScreen = this.hasScreen = false;
    this.round = this.failures = 0;
    this.you = -1;
    this.host = null;
    this.players = [];
    this.hasBeenIn = this.isDown = false;
  }

  start() { this.say({ t: 'start' }); }
  finish() { this.say({ t: 'finish' }); }
  move(p: Position) { this.say({ t: 'pos', p }); }
  steer(steer: number, taps: number) { this.say({ t: 'in', v: [steer, taps] }); }
  tell(id: number | null, n: number, v: number) { this.say({ t: 'tell', id, n, v }); }
  end(rows: Row[]) { this.say({ t: 'over', rows }); }
  /** The server only looks at long messages that begin like this. */
  signal(to: number | null, data: string) { this.say(to === null ? { t: 'signal', data } : { t: 'signal', to, data }); }

  /** False when it is too soon after the last one, or there is no line. */
  emote(emote: number) {
    const now = performance.now();
    if (!this.isIn || now - this.emotedAt < EMOTE_GAP) return false;
    this.emotedAt = now;
    this.say({ t: 'emote', e: emote });
    return true;
  }

  // --- The line --------------------------------------------------------------

  private say(message: object) {
    if (this.isIn && this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private connect() {
    clearTimeout(this.retry);
    this.drop();
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/parties/${this.code}`;
    let socket: WebSocket;
    try { socket = new WebSocket(url); } catch { this.lost(null); return; }
    this.socket = socket;
    this.heardAt = performance.now();
    socket.onopen = () => {
      if (socket !== this.socket) return;
      this.heardAt = performance.now();
      socket.send(JSON.stringify(this.isScreen ? { t: 'hello', screen: true, key: this.key } : { t: 'hello', name: this.name, key: this.key }));
      this.ping();
    };
    socket.onmessage = ({ data }) => { if (socket === this.socket) this.hear(data); };
    socket.onclose = ({ code }) => { if (socket === this.socket) this.lost(code); };
  }

  /** Forgets the current socket without telling anybody. */
  private drop() {
    const { socket } = this;
    this.socket = null;
    this.isIn = false;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    try { socket.close(); } catch { /* it was never open */ }
  }

  private ping() {
    this.pingAt = performance.now();
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send('ping');
  }

  /** Every second. */
  private check() {
    if (!this.socket) return;
    const now = performance.now();
    // A sleeping page hears nothing, and that proves nothing.
    if (now - this.heardAt > SILENCE && !document.hidden) this.lost(null);
    else if (now - this.pingAt > BEAT) this.ping();
  }

  /** The page is back: an answer within a moment, or a new connection. */
  private wake() {
    if (!this.socket) {
      // It was waiting for the next try, which may as well be now.
      if (this.isDown) this.connect();
      return;
    }
    if (this.socket.readyState === WebSocket.CONNECTING) return;
    this.heardAt = performance.now() - SILENCE + 2500;
    this.ping();
  }

  private fail(what: Trouble) {
    this.leave();
    this.on.trouble(what);
  }

  private lost(why: number | null) {
    this.drop();
    if (!this.code) return;
    if (why === 4001) return this.fail('full');
    if (why === 4002) return this.fail('elsewhere');
    if (why === 4004) return this.fail('screen');
    this.failures++;
    if (this.hasBeenIn && !this.isDown) {
      this.isDown = true;
      this.on.line(false);
    }
    if (why === 4003 && document.hidden) return; // dropped for being asleep: wake() goes back in
    const { code } = this;
    const later = () => {
      const wait = RETRY[Math.min(this.failures, RETRY.length) - 1];
      this.retry = window.setTimeout(() => this.connect(), wait * (0.8 + 0.4 * Math.random()));
    };
    // Trying to get in for the first time, or after a few vain tries, the reason matters.
    if (this.hasBeenIn && this.failures !== 4) return later();
    void whyNot(code).then((what) => {
      if (this.code !== code || this.socket) return;
      if (what === 'unknown') this.fail(this.hasBeenIn ? 'ended' : 'unknown');
      else if (!this.hasBeenIn && (what === 'busy' || this.failures >= 3)) this.fail(what);
      else later();
    });
  }

  // --- What the server says --------------------------------------------------

  private hear(data: unknown) {
    this.heardAt = performance.now();
    if (data === 'pong') {
      this.delay = Math.min(400, (this.heardAt - this.pingAt) / 2);
      return;
    }
    if (typeof data !== 'string' || data.length > 8192) return;
    let m: unknown;
    try { m = JSON.parse(data); } catch { return; }
    if (!isObject(m)) return;
    if (m.t === 'pos') {
      if (isId(m.id) && m.id !== this.you && isPosition(m.p)) this.on.position(m.id, m.p);
    } else if (m.t === 'in') {
      if (!this.isScreen || !isId(m.id) || !Array.isArray(m.v)) return;
      const [steer, taps] = m.v as unknown[];
      if (Number.isFinite(steer) && Math.abs(steer as number) <= 1 && isWhole(taps, 0, 1e6)) this.on.steer(m.id, steer as number, taps);
    } else if (m.t === 'tell') {
      if (!this.isScreen) this.on.tell(m.n as number, m.v as number);
    } else if (m.t === 'signal') {
      if (typeof m.data !== 'string') return;
      if (!this.isScreen) this.on.signal(null, m.data);
      else if (isId(m.id)) this.on.signal(m.id, m.data);
    } else if (m.t === 'room') {
      const players = readPlayers(m.players);
      if (!players || (this.isScreen ? m.you !== null : !isId(m.you)) || !(m.host === null || isId(m.host)) || !isWhole(m.round, 0, 1e6)) return;
      if (m.phase !== 'lobby' && m.phase !== 'race') return;
      const wasDown = this.isDown;
      Object.assign(this, { players, kind: m.kind === 'tv' ? 'tv' : 'phones', hasScreen: m.screen === true, you: m.you ?? -1, host: m.host, round: m.round, phase: m.phase });
      this.isIn = this.hasBeenIn = true;
      this.isDown = false;
      this.failures = 0;
      if (wasDown) this.on.line(true);
      this.on.room();
    } else if (m.t === 'race') {
      const racers = readPlayers(m.racers);
      if (!racers || !isWhole(m.round, 1, 1e6) || !isWhole(m.seed, 0, 0x7fffffff) || m.length !== 1000 || !isWhole(m.startsIn, 0, 20_000)) return;
      if (!this.isScreen && !racers.some((racer) => racer.id === this.you)) return;
      const startsAt = Date.now() + Math.max(0, m.startsIn - this.delay);
      this.on.race({ round: m.round, seed: m.seed, length: m.length, startsAt, racers });
    } else if (m.t === 'emote') {
      if (isId(m.id) && m.id !== this.you && isWhole(m.e, 0, EMOTES - 1)) this.on.emote(m.id, m.e);
    } else if (m.t === 'finish') {
      if (isId(m.id) && isWhole(m.place, 1, MAX_PLAYERS) && isWhole(m.time, 0, 3.6e6)) this.on.finish(m.id, m.place, m.time);
    } else if (m.t === 'over') {
      const results = readResults(m.results);
      if (results && isWhole(m.round, 1, 1e6)) this.on.over(m.round, results);
    } else if (m.t === 'error') {
      if (m.error === 'alone') this.on.refused('alone');
      else if (m.error === 'no_screen' && !this.isScreen) this.on.refused('no_screen');
      else if (m.error === 'full') this.fail('full');
      else if (m.error === 'invalid_name') this.fail('name');
    }
  }
}

// --- A race that survives losing the page --------------------------------------

export interface Saved { code: string; race: Race; you: number; s: number; finished: boolean }

/** Phones may throw the page away while another app is open. */
export const keepRace = (saved: Saved | null) => visit.set('race', saved && JSON.stringify(saved));

export function savedRace(code: string, round: number, you: number): Saved | null {
  try {
    const v: unknown = JSON.parse(visit.get('race') ?? 'null');
    if (!isObject(v) || v.code !== code || v.you !== you || !isObject(v.race)) return null;
    const { race } = v, racers = readPlayers(race.racers);
    if (race.round !== round || !racers || !isWhole(race.seed, 0, 0x7fffffff) || race.length !== 1000) return null;
    if (!Number.isFinite(race.startsAt) || !Number.isFinite(v.s) || (v.s as number) < 0 || (v.s as number) > 1100) return null;
    return { code, you, s: v.s as number, finished: v.finished === true, race: { round, seed: race.seed, length: 1000, startsAt: race.startsAt as number, racers } };
  } catch {
    return null;
  }
}

/** The party this visit is in, to go back to after a reload. */
export const keepParty = (code: string | null) => visit.set('party', code);
export const savedParty = () => { const code = visit.get('party'); return isCode(code) ? code : null; };
