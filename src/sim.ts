// Game rules and course generation. No rendering and no DOM in here, so the same
// code runs in the browser and in test/course.ts.

/** Half width of the skiable piste, in metres. */
export const HALF_WIDTH = 7.2;
/** Beyond this the soft edge pushes back. The flags stand just outside it. */
export const EDGE = HALF_WIDTH - 0.5;
export const FLAG_OFF = EDGE + 0.35;
/** Flags stand every other row, and on every row where the piste turns. */
export const FLAG_ROW = 2.3;
/** Distance signs, and arches over the piste. */
export const SIGN_EVERY = 100;
export const ARCH_EVERY = 500;
/** Average steepness: metres dropped per metre travelled. */
export const SLOPE = 0.35;
export const SKIER_R = 0.3;
export const STEP = 1 / 120;

/** Everything before Snowman is solid. Ball and Cat move. */
export const Kind = { Pine: 0, Log: 1, Fence: 2, Rail: 3, Ball: 4, Cat: 5, Snowman: 6, Ramp: 7, Gem: 8, Ice: 9 } as const;
export type Kind = (typeof Kind)[keyof typeof Kind];
export const KIND_COUNT = 10;
/** Lines from one point to another, at any angle. */
export const isLine = (kind: Kind) => kind === Kind.Fence || kind === Kind.Rail;

/**
 * r: collision radius, hw/hl: extra half width and length, h: height a jump must clear.
 * A hop peaks at 0.9 m: it clears logs and low fences, and floats over ice. A ramp jump
 * also clears, near its top, snowmen and snowballs. Nothing clears pines or the snowcat.
 */
const SHAPE: Record<Kind, { r: number; hw: number; h: number; hl?: number }> = {
  [Kind.Pine]: { r: 0.62, hw: 0, h: 9 },
  [Kind.Log]: { r: 0.36, hw: 1.35, h: 0.6 },
  [Kind.Fence]: { r: 0.18, hw: 1, h: 0.66 },
  [Kind.Rail]: { r: 0.16, hw: 1, h: 0.6 },
  [Kind.Ball]: { r: 0.95, hw: 0, h: 1.9 },
  [Kind.Cat]: { r: 0.45, hw: 0.95, h: 9, hl: 1.5 },
  [Kind.Snowman]: { r: 0.75, hw: 0, h: 2.1 },
  [Kind.Ramp]: { r: 0, hw: 1.45, h: 0 },
  [Kind.Gem]: { r: 0, hw: 0, h: 0 },
  [Kind.Ice]: { r: 0, hw: 2.4, h: 0, hl: 3.8 },
};

export const RAMP_LEN = 3.6;
export const RAMP_H = 1.15;
const GRAVITY = 15;
const LAUNCH = 7;
const SPAWN_AHEAD = 78;
/** Learning to ski, for whoever is new: where the turns are over and it is time to jump, and where the piste proper begins. */
export const PRACTICE = { jump: 72, end: 104 };
const PRACTICE_PACE = 0.82;
const KEEP_BEHIND = 34;
export const POOL = 240;
const COMBO_TIME = 4;

// --- Speed -------------------------------------------------------------------

// Landing a trick gives a burst that fades and a little speed that stays.
const BURST_MAX = 3.5;
const BURST_TIME = 1.7;
const FLOW_MAX = 2.5;
const FLOW_SHARE = 0.16;
const HOP_BOOST = 1.1;
export const TOP_SPEED = 35;

// --- Tricks ------------------------------------------------------------------

const HOP = 5.2; // take-off speed of a hop: 0.69 s in the air
const HOP_PREP = 0.055; // crouch before the pop
const HOP_REST = 0.3; // seconds on the snow before the next hop
const TAP_MEMORY = 0.16; // a slightly early tap still counts
const STALE_TIME = 2.6; // seconds for a repeated hop to feel fresh again
const DONE = 0.86; // share of a trick that must be finished to land it
const FORGIVEN = 0.16; // barely started: landing simply cancels it
const WOBBLE_TIME = 0.6;
const SHIELD_TIME = 1.7; // seconds without collisions after getting up in a race
const BRAKES = 22; // m/s², to stop after the finish line
const HOP_COMBO = 3; // hops alone take the combo this far
const SMASH_POINTS = 10; // for going through a snowman

// --- Sliding along rails and fences ------------------------------------------

const GRAB_SIDE = 0.85; // metres to either side from which the skis find the line
const GRAB_TURN = 0.95; // most the skier may be turned away from it, in radians
const GRAB_OVER = 0.14, GRAB_UNDER = 0.32; // how far above or below its top the skis may come down
const STEP_UP = 0.3; // a line this low can be ridden onto straight from the snow
const SLIDE_POINTS = 3; // per metre
const SLIDE_DROP = 2.4; // take-off speed where the line ends
const RAIL_EDGE = 5.8; // the furthest from the middle that one can be
const RAIL_GEMS = 0.2; // how likely it is to have gems along it

export const Trick = { None: -1, Spin: 0, Grab: 1, Eagle: 2, Back: 3, Front: 4, Tornado: 5 } as const;
export type Trick = (typeof Trick)[keyof typeof Trick];

/** hop and air are how long the trick takes in each kind of jump, in seconds (0: not available). */
export const TRICKS: { name: string; hop: number; air: number; hopPoints: number; airPoints: number; boost: number }[] = [
  { name: 'Giro 360', hop: 0.5, air: 0.46, hopPoints: 14, airPoints: 45, boost: 2 },
  { name: 'Agarrón', hop: 0.48, air: 0.42, hopPoints: 10, airPoints: 30, boost: 1.6 },
  { name: 'Águila', hop: 0.48, air: 0.42, hopPoints: 10, airPoints: 30, boost: 1.6 },
  { name: 'Mortal atrás', hop: 0, air: 0.56, hopPoints: 0, airPoints: 60, boost: 2.4 },
  { name: 'Mortal al frente', hop: 0, air: 0.56, hopPoints: 0, airPoints: 60, boost: 2.4 },
  { name: '¡Tornado!', hop: 0, air: 0.8, hopPoints: 0, airPoints: 130, boost: 3.5 },
];

export interface Ent {
  slot: number;
  /** Which one it is on this piste: the same for everybody who comes down it. */
  serial: number;
  kind: Kind;
  x: number;
  s: number;
  /** Height above the snow, only used by gems. */
  alt: number;
  r: number;
  hw: number;
  hl: number;
  h: number;
  scale: number;
  rot: number;
  alive: boolean;
  passed: boolean;
  /** Moving things only: metres travelled per metre the skier advances (0: still). */
  pace: number;
  /** Where the skier will meet it, its offset there, its sideways drift and its lead. */
  meet: number;
  off: number;
  drift: number;
  lead: number;
  /** Long things lie along the piste: metres sideways per metre down. */
  lean: number;
  /** Fences and rails only: the angle they run at, 0 straight across. */
  turn: number;
  /** Can be slid along. dip is how much lower it starts: down on the snow, to ride onto it. */
  ride: boolean;
  dip: number;
  /** Things that make up one row count as one when passing close to them. 0: on its own. */
  group: number;
  /** The least there has been between it and the skier, and whether the skier flew over it. */
  close: number;
  over: boolean;
}

/** What came after going over a cliff. */
export type Landing = 'none' | 'zone' | 'deep';

export type EventName = 'near' | 'over' | 'gem' | 'smash' | 'hop' | 'launch' | 'grind' | 'grindEnd' | 'trick' | 'land' | 'wobble' | 'crash' | 'comboEnd';

export interface Hooks {
  spawn(e: Ent): void;
  despawn(e: Ent): void;
  event(name: EventName, e: Ent | null, value: number): void;
}

// --- The way down ------------------------------------------------------------
//
// The middle of the piste is a cubic B-spline whose points come from the seed alone,
// in order, so it depends on seed and distance and on nothing else. There is one
// piste at a time: setCourse() is called before anything asks where it goes.

export const BEND = 12; // metres between control points
const TURN_STEP = 0.2; // most the direction changes from one point to the next
const knots: number[] = [];
let knotRand = () => 0.5, courseSeed: number | null = null;
let aim = 0, going = 0, hold = 0, turns = 0, side = 1;

export function setCourse(seed: number) {
  if (seed === courseSeed) return;
  courseSeed = seed;
  knotRand = mulberry(seed ^ 0x6c62272e);
  knots.length = 0;
  for (let i = 0; i < 6; i++) knots.push(0); // the start is straight
  aim = going = hold = 0;
  cliffs.length = cliffNear = 0;
  cliffRand = mulberry(seed ^ 0x3c6ef372);
  side = knotRand() < 0.5 ? -1 : 1;
  turns = 2;
}

/** How sharply the piste may head to one side, metres sideways per metre down. */
const windiness = (s: number) => 0.06 + 0.34 * (1 - Math.exp(-Math.max(0, s - 110) / 1100));

/** Control point k. Also feeds the shaders, which draw the same curve. */
export function knot(k: number) {
  while (knots.length <= k) {
    const s = knots.length * BEND, x = knots[knots.length - 1];
    if (hold-- <= 0) {
      if (turns <= 0) {
        // Somewhere to rest.
        aim = (knotRand() - 0.5) * 0.08;
        hold = 5 + Math.floor(knotRand() * 3);
        turns = 2 + Math.floor(knotRand() * 3);
      } else {
        turns--;
        // Mostly one way and then the other, sometimes the same way again.
        side = Math.abs(x) > 30 ? -Math.sign(x) : knotRand() < 0.8 ? -side : side;
        aim = side * windiness(s) * (0.5 + 0.5 * knotRand());
        hold = 4 + Math.floor(knotRand() * 5);
      }
    }
    going += clamp(aim - going, -TURN_STEP, TURN_STEP);
    knots.push(x + going * BEND);
  }
  return k < 0 ? 0 : knots[k];
}

export function centerX(s: number) {
  const at = s / BEND, k = Math.floor(at), t = at - k, u = 1 - t;
  return (
    u * u * u * knot(k - 1) + (3 * t * t * t - 6 * t * t + 4) * knot(k) +
    (3 * u * u * u - 6 * u * u + 4) * knot(k + 1) + t * t * t * knot(k + 2)
  ) / 6;
}

/** Metres the piste moves sideways per metre down. */
export function centerSlope(s: number) {
  return (centerX(s + 0.5) - centerX(s - 0.5));
}

// --- Cliffs ------------------------------------------------------------------
//
// Planned like the piste, from the seed and in order, far ahead of the skier: the
// snow, the scenery and the obstacles all have to know about them beforehand.

export interface Cliff {
  /** Where the edge is and how far down it goes. */
  s: number; drop: number;
  /** Part of the piste it takes, as offsets from the middle. */
  a: number; b: number;
  /** The way over it: a straight line in the world, through x at the edge. */
  x: number; lean: number;
  /** The landing zone: half its width, and where it ends. start is where to line up. */
  half: number; start: number; end: number;
}

export const CLIFF_RISE = 26; // metres over which the snow flattens out before the edge
export const CLIFF_SIDE = 2.5; // and over which a partial cliff fades out to its side
const CLIFF_FIRST = 590;
const CLIFF_VY = 4.2;
const cliffs: Cliff[] = [];
let cliffRand = () => 0.5;
let cliffNear = 0; // where the last search ended

export const lineAt = (c: Cliff, s: number) => c.x + c.lean * (s - c.s);

function planCliff() {
  const last = cliffs[cliffs.length - 1], from = last ? last.s : 0, late = 1 - Math.exp(-from / 2500);
  let s = last ? from + mix(420, 260, late) * (0.85 + 0.3 * cliffRand()) : CLIFF_FIRST;
  const wish = last ? (cliffRand() - 0.5) * 6.5 : 0;
  const isWhole = last !== undefined && cliffRand() < mix(0.3, 0.75, late);
  const half = last ? mix(2.6, 1.35, 1 - Math.exp(-(from - 300) / 2200)) : 3;
  const drop = last ? mix(2.2, 3.4, late) * (0.9 + 0.2 * cliffRand()) : 1.9;
  for (; ; s += 6) {
    // The whole landing stays clear of the arches.
    const arch = Math.round(s / ARCH_EVERY) * ARCH_EVERY;
    if (arch > 0 && s > arch - 66 && s < arch + 32) continue;
    const pace = Math.min(TOP_SPEED, coursePace(s) + 1);
    const start = s - Math.max(15, pace * 0.95), end = s + 8 + pace * 1.14;
    const lean = (centerX(end) - centerX(start)) / (end - start);
    // Straight on over the edge, and well inside the flags all the way.
    const at = [wish, wish / 2, 0].find((off) => {
      for (let z = start; z <= end + 6; z += 3) {
        if (Math.abs(centerX(s) + off + lean * (z - s) - centerX(z)) > EDGE - half - 0.9) return false;
      }
      return true;
    });
    if (at === undefined) continue;
    const covers = at < 0 ? -1 : 1;
    cliffs.push({
      s, drop, half, lean, start, end, x: centerX(s) + at,
      a: isWhole || covers < 0 ? -16 : at - half - 1, b: isWhole || covers > 0 ? 16 : at + half + 1,
    });
    return;
  }
}

/** The first cliff that is not over yet at s. */
export function nextCliff(s: number, skip = 0): Cliff {
  while (cliffNear > 0 && cliffs[cliffNear - 1].end > s) cliffNear--;
  while (true) {
    while (cliffs.length <= cliffNear + skip) planCliff();
    if (cliffs[cliffNear].end > s) return cliffs[cliffNear + skip];
    cliffNear++;
  }
}

/** Is any part of a cliff, from lining up to landing, between these two points? */
const nearCliff = (from: number, to: number) => nextCliff(from).start < to;

/** How much of the drop is there at this offset, 0..1. */
const cliffPart = (c: Cliff, off: number) => {
  const t = clamp(Math.min(off - c.a, c.b - off) / CLIFF_SIDE + 1, 0, 1);
  return t * t * (3 - 2 * t);
};

/** Extra height of the snow leading up to an edge. It is gone right after it. */
export function lipY(x: number, s: number) {
  const c = nextCliff(s);
  if (s >= c.s || s < c.s - CLIFF_RISE) return 0;
  const u = 1 - (c.s - s) / CLIFF_RISE;
  return c.drop * u * u * cliffPart(c, x - centerX(s));
}

/** How much the piste changes direction between two points. */
function turning(from: number, to: number) {
  let lo = Infinity, hi = -Infinity;
  for (let s = from; s < to + 4; s += 4) {
    const v = centerSlope(Math.min(s, to));
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return hi - lo;
}

const isBend = (s: number) => Math.abs(centerSlope(s + 9) - centerSlope(s - 9)) > 0.07;
export const hasFlag = (row: number) => row >= 0 && (row % 2 === 0 || isBend(row * FLAG_ROW));

// --- Terrain. The same formulas exist in GLSL (GROUND_GLSL in shaders.ts) ----

export function groundY(x: number, s: number) {
  return (
    -SLOPE * s +
    1.1 * Math.sin(s * 0.052) +
    0.32 * Math.sin(s * 0.13 + x * 0.11) +
    0.24 * Math.sin(x * 0.31 - s * 0.045) + lipY(x, s)
  );
}

const MOVER_EDGE = 5.7;

/**
 * Position of a moving obstacle when the skier has reached s. Tying it to the
 * skier's progress, not to the clock, fixes the meeting point: whatever the speed,
 * the way past it that the generator checked is really there.
 */
export function moverAt(e: Ent, s: number, out: { x: number; s: number }) {
  const d = Math.max(-e.lead, s - e.meet);
  out.s = e.meet + e.pace * d;
  out.x = centerX(out.s) + clamp(e.off + e.drift * d, -MOVER_EDGE, MOVER_EDGE);
}

/** An arch hides a strip of snow uphill of it for a moment, so nothing stands there. */
function underArch(s: number, before = 12, after = 2) {
  const arch = Math.round(s / ARCH_EVERY) * ARCH_EVERY;
  return arch > 0 && s > arch - before && s < arch + after;
}

// --- Helpers -----------------------------------------------------------------

export function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** The safe line never asks for more than this, sideways per metre down. Skiers reach 1.16. */
const STEEPEST = 0.74;

export const difficulty = (s: number) => 1 - Math.exp(-Math.max(0, s - 40) / 950);
/** Keeps the first 300 m gentle and never quite stops growing. */
export const cruiseSpeed = (s: number) =>
  12 + 12 * (1 - Math.exp(-s / 900)) + 6.5 * (1 - Math.exp(-Math.max(0, s - 300) / 2200));
/** What the course is spaced for: it leaves room for the speed won with tricks. */
const coursePace = (s: number) => cruiseSpeed(s) + clamp((s - 150) * 0.005, 0, 4.5);
/** Second wind of difficulty: longer pieces and narrower ways through. */
const lateness = (s: number) => 1 - Math.exp(-Math.max(0, s - 500) / 1800);
/** And a third one, for whoever gets this far. */
const depth = (s: number) => 1 - Math.exp(-Math.max(0, s - 1100) / 1200);

type Piece = 'rails' | 'gates' | 'slalom' | 'funnel' | 'diagonal' | 'island' | 'avenue' | 'lane' | 'ramp' | 'ice' | 'fences' | 'ball' | 'cat' | 'clearing';
/** What a row is made of: pines alone, or a low fence with pines along it. */
type Look = 'pines' | 'fence';

/** Distance from which each new thing appears. */
const DEBUTS: [Piece, number][] = [['rails', 170], ['ice', 400], ['fences', 720], ['ball', 1080], ['cat', 1500]];
const WOODS: [Piece, number][] = [['gates', 26], ['slalom', 20], ['funnel', 16], ['diagonal', 18], ['island', 20], ['avenue', 14], ['lane', 22], ['rails', 14]];
const SETS: [Piece, number][] = [['ramp', 60], ['rails', 42], ['ice', 12], ['fences', 16], ['ball', 18], ['cat', 14]];

export class Sim {
  // Skier. The p* fields hold the previous step, for render interpolation.
  x = 0; s = 0; alt = 0; heading = 0;
  px = 0; ps = 0; palt = 0; pheading = 0;
  turnRate = 0;
  speed = 0;
  vy = 0;
  grounded = true;
  airTime = 0;
  inPowder = false;
  onIce = false;
  /** Speed won with tricks: burst fades, flow stays until a wobble. */
  burst = 0;
  flow = 0;
  crashed = false;
  crashedInto: Ent | null = null;
  time = 0;

  // Tricks
  /** True when the current jump came from a ramp. */
  big = false;
  /** 1 while crouching for a hop, 0 otherwise. */
  prep = 0;
  /** Goes from 1 to 0 while recovering from a bad landing. */
  wobble = 0;
  trick: Trick = Trick.None;
  trickT = 0;
  trickLen = 1;
  trickDir = 1;
  /** What the last landing contained, for the interface. */
  readonly landed: Trick[] = [];
  trickCount = 0;
  landing: Landing = 'none';
  cliffCount = 0;
  zoneCount = 0;
  private over: Cliff | null = null;
  private deep = 0; // seconds left of ploughing through deep snow
  private prepLeft = 0;
  private rest = 0;
  private stale = 0;
  private fresh = 1;
  private tapLeft = 0;
  private tapSteer = 0;
  private lastTrick: Trick = Trick.None;
  private onRamp = false;
  private rampAlt = 0;
  /** What the skis are sliding along, if anything, and for how many metres so far. */
  riding: Ent | null = null;
  slid = 0;
  grindCount = 0;
  private lastRail = 0; // the run that already counted for the combo
  private trickRand = mulberry(1);

  // Score
  points = 0;
  combo = 0;
  comboLeft = 0;
  bestCombo = 0;
  nearCount = 0;
  gemRun = 0;

  readonly ents: Ent[] = [];
  private free: number[] = [];
  private live: number[] = [];

  // Generator: a safe line made of nodes; every obstacle must stay clear of it.
  private rand = mulberry(1);
  private way: { s: number; p: number }[] = [];
  private side = 1;
  private laneX = 0; private laneS = 0; private laneLean = 0;
  private last: Piece = 'clearing';
  private sinceSet = 0;
  private sinceRest = 0;
  private debuts = 0;
  private groups = 0;
  private lastNear = 0; // the row that was passed close to
  private spot = { x: 0, s: 0 };
  private onNode: ((s: number, x: number) => void) | null = null;

  // Races between friends
  /** Where the race ends, in metres. 0: an endless run. Set it before reset(). */
  goal = 0;
  /** Wider openings, for a group on a shared screen. The same for all of them, and set before reset(). */
  isWide = false;
  /** Begins with a few trees to learn on. Set it before reset(). */
  isPractice = false;
  /** To which side its first trees are passed, 1 or -1. For the tests. */
  practiceSide = 1;
  /** Seconds left in which nothing can be hit, after getting up. */
  shield = 0;
  /** Past the finish: brakes to a stop here and nothing counts any more. 0: still racing. */
  private stopAt = 0;
  private safeLine: [number, number][] = [];
  private laid = 0; // things put on the piste so far

  // On a shared screen
  /** Scales the speed: a little help for whoever is behind. */
  help = 1;
  /** Seconds that the steering takes to get here. The turn is worked out as if it had not. */
  lag = 0;
  private lateHeading = 0; private lateRate = 0; // the turn as it arrived, before making up for the delay
  private keep = KEEP_BEHIND;

  constructor(private hooks: Hooks) {
    for (let i = 0; i < POOL; i++) {
      this.ents.push({
        slot: i, serial: 0, kind: Kind.Pine, x: 0, s: 0, alt: 0, r: 0, hw: 0, hl: 0, h: 0,
        scale: 1, rot: 0, alive: false, passed: false, pace: 0, meet: 0, off: 0, drift: 0, lead: 0, lean: 0,
        turn: 0, ride: false, dip: 0, group: 0, close: 0, over: false,
      });
    }
  }

  get score() {
    return Math.floor(this.s) + this.points;
  }

  get liveCount() {
    return this.live.length;
  }

  /** 0..1, how much of a trick's push is left. */
  get rush() {
    return this.burst / BURST_MAX;
  }

  get multiplier() {
    return clamp(this.combo, 1, 10);
  }

  /** Tests can listen to the safe line as it is laid out. */
  tracePath(fn: (s: number, x: number) => void) {
    this.onNode = fn;
  }

  /** who tells apart the tricks of several skiers on the same piste. */
  reset(seed: number, who = 0) {
    setCourse(seed);
    this.clear();
    this.free.length = 0;
    for (let i = POOL - 1; i >= 0; i--) this.free.push(i);

    this.x = this.px = 0;
    this.s = this.ps = 0;
    this.alt = this.palt = 0;
    this.heading = this.pheading = 0;
    this.turnRate = 0;
    this.speed = 5;
    this.vy = 0;
    this.grounded = true;
    this.airTime = 0;
    this.inPowder = this.onIce = false;
    this.burst = this.flow = 0;
    this.crashed = false;
    this.crashedInto = null;
    this.time = 0;
    this.points = this.combo = this.comboLeft = this.bestCombo = this.nearCount = this.gemRun = 0;

    this.big = this.onRamp = false;
    this.over = null;
    this.landing = 'none';
    this.deep = this.cliffCount = this.zoneCount = 0;
    this.prep = this.prepLeft = this.rest = this.stale = this.tapLeft = this.wobble = this.trickCount = 0;
    this.rampAlt = this.slid = this.grindCount = this.lastRail = 0;
    this.riding = null;
    this.trick = this.lastTrick = Trick.None;
    this.landed.length = 0;

    this.rand = mulberry(seed);
    this.trickRand = mulberry((seed ^ 0x2f6e2b1) + who * 7919); // tricks must not change the course
    this.side = this.rand() < 0.5 ? -1 : 1;
    this.sinceSet = this.sinceRest = this.debuts = this.groups = this.lastNear = 0;
    this.last = 'clearing';
    this.shield = this.stopAt = this.laid = this.lateHeading = this.lateRate = 0;
    this.help = 1;
    this.keep = KEEP_BEHIND;
    this.safeLine.length = 0;
    this.way = [{ s: 0, p: 0 }];
    this.lay(0, 0);
    if (this.isPractice) this.practise();
    else this.open();
    this.generate();
  }

  /** An empty start, with the first snowman within reach. */
  private open() {
    this.go(14, 0);
    this.go(16, this.side);
    this.go(12, this.side);
    this.gems(16, 27, 4);
    this.add(Kind.Snowman, this.side * 2.4, 34, 1, 1);
  }

  /** Trees to go round on one side, trees to go round on the other, and a log to jump over. */
  private practise() {
    const { side } = this, wide = 3.6;
    this.practiceSide = side;
    const grove = (s: number, way: number) => {
      const group = ++this.groups;
      for (const [off, ds, size] of [[0.3, 0, 0.9], [-1.5, -0.8, 1.05], [-3.4, 0.5, 0.95], [-5, -0.5, 1.1]]) this.add(Kind.Pine, way * off, s + ds, size, off * 7, 0, { group });
    };
    this.go(18, 0);
    this.go(11, side * wide);
    this.go(10, side * wide);
    this.go(20, -side * wide);
    this.go(9, -side * wide);
    this.go(PRACTICE.jump + 6 - this.tip.s, -side * 4.2);
    this.go(PRACTICE.end - this.tip.s, -side * 4.2);
    grove(33, side);
    grove(63, -side);
    this.gems(19, 36, 5);
    this.gems(45, 66, 6);
    // The way round is there too, by the edge.
    const logs = 92, group = ++this.groups, { hw } = SHAPE[Kind.Log];
    for (let off = -side * 1.1; Math.abs(off) + hw < EDGE; off += side * 2.8) this.add(Kind.Log, off, logs, 1, off, 0, { group });
    for (let i = 0; i < 4; i++) this.add(Kind.Gem, side * 0.8, logs - 3 + i * 2, 1, i * 0.5, [1.3, 1.8, 1.8, 1.3][i]);
  }

  /** Still on the part to learn on. */
  get isPractising() { return this.isPractice && this.s < PRACTICE.end; }

  /** Takes everything off the piste. */
  clear() {
    for (const i of this.live) {
      this.ents[i].alive = false;
      this.hooks.despawn(this.ents[i]);
    }
    this.live.length = 0;
  }

  /** Notes a point of the safe line, for whoever has to go back to it. */
  private lay(s: number, x: number) {
    this.onNode?.(s, x);
    const line = this.safeLine;
    line.push([s, x]);
    while (line.length > 2 && line[1][0] < this.s - 40) line.shift();
  }

  // --- Races -----------------------------------------------------------------

  /** Where nothing stands in the way at s, near the skier. */
  safeX(s: number) {
    const line = this.safeLine;
    let k = 0;
    while (k < line.length - 2 && line[k + 1][0] < s) k++;
    const [s0, x0] = line[k], [s1, x1] = line[k + 1];
    const off0 = x0 - centerX(s0), off1 = x1 - centerX(s1);
    return centerX(s) + mix(off0, off1, clamp((s - s0) / (s1 - s0), 0, 1));
  }

  /** After a crash in a race: up again on the safe line, slow and out of reach for a moment. */
  recover(s: number) {
    this.s = this.ps = s;
    this.x = this.px = this.safeX(s);
    this.alt = this.palt = this.vy = this.airTime = this.turnRate = this.rampAlt = 0;
    this.heading = this.pheading = this.lateHeading = Math.atan(this.safeX(s + 1) - this.safeX(s));
    this.lateRate = 0;
    this.speed = 7;
    this.grounded = true;
    this.crashed = this.big = this.onRamp = this.onIce = this.inPowder = false;
    this.crashedInto = null;
    this.over = this.riding = null;
    this.trick = Trick.None;
    this.landed.length = 0;
    this.prep = this.prepLeft = this.tapLeft = this.rest = this.wobble = this.deep = 0;
    this.combo = this.comboLeft = this.burst = 0;
    this.flow *= 0.5;
    this.shield = SHIELD_TIME;
  }

  /** Goes on with a race from s, for a phone that lost the page halfway. */
  skipTo(s: number) {
    while (this.s < s) {
      this.s = Math.min(s, this.s + 6);
      this.x = 1e4; // far from everything, so that nothing counts
      this.collide();
      this.generate();
    }
    this.recover(s);
  }

  /** Nobody rides this one: it lays the piste for a group that goes from rear to front. */
  scout(front: number, rear: number) {
    this.keep = Math.max(KEEP_BEHIND, front - rear + 24);
    this.x = 1e4;
    for (;;) {
      this.s = Math.min(front, this.s + 6);
      this.collide();
      this.generate();
      if (this.s >= front) return;
    }
  }

  /** Steering that follows the safe line, for a skier whose player is not there. */
  autopilot() {
    const to = this.s + this.speed * 0.16;
    return clamp(Math.atan(this.safeX(to + 1) - this.safeX(to) + 0.3 * (this.safeX(this.s) - this.x)) / 0.86, -1, 1);
  }

  /** Over the line. */
  brake(at: number) {
    this.stopAt = at;
    this.combo = this.comboLeft = 0;
  }

  // --- Simulation ------------------------------------------------------------

  /** Advance one fixed step. steer goes from -1 (left on screen) to 1 (right). */
  step(steer: number) {
    const dt = STEP;
    this.px = this.x; this.ps = this.s; this.palt = this.alt; this.pheading = this.heading;
    if (this.crashed) return;
    this.time += dt;
    this.shield = Math.max(0, this.shield - dt);

    // Heading behaves like a damped spring: it takes a moment to bite and
    // settles with a hint of overshoot, which is what gives the skier weight.
    const control = !this.grounded ? (this.big ? 0.3 : 0.62) : this.wobble > 0 ? 0.55 : this.onIce ? 0.3 : 1;
    const target = clamp(steer, -1, 1) * 0.86;
    if (this.lag > 0) {
      this.lateRate += ((target - this.lateHeading) * 95 - this.lateRate * 15.5) * control * dt;
      this.lateHeading += this.lateRate * dt;
      this.heading = this.lateHeading;
      this.turnRate = this.lateRate;
    }
    for (let ahead = this.lag; ahead >= 0; ahead -= dt) {
      this.turnRate += ((target - this.heading) * 95 - this.turnRate * 15.5) * control * dt;
      this.heading += this.turnRate * dt;
    }
    if (!this.lag) { this.lateHeading = this.heading; this.lateRate = this.turnRate; }

    this.burst *= Math.exp(-dt / BURST_TIME);
    const wanted = this.help * (this.isPractising ? PRACTICE_PACE : 1) * Math.min(TOP_SPEED, cruiseSpeed(this.s) + this.flow + this.burst) * (1 - 0.1 * Math.abs(this.heading)) * (this.inPowder || this.deep > 0 ? 0.8 : 1);
    const push = this.burst > 0.3 && wanted > this.speed ? 3.5 : this.time < 2 ? 1.7 : 1.2;
    this.speed += (wanted - this.speed) * (1 - Math.exp(-push * dt));
    if (this.stopAt) this.speed = Math.min(this.speed, Math.sqrt(2 * BRAKES * Math.max(0, this.stopAt - this.s)));
    if (this.riding) this.slideOn(this.riding, dt);
    else {
      this.x += this.speed * Math.sin(this.heading) * dt;
      this.s += this.speed * Math.cos(this.heading) * dt;
    }
    this.deep = Math.max(0, this.deep - dt);

    // Deep snow at the edges pushes back instead of killing.
    const off = this.x - centerX(this.s);
    const over = Math.abs(off) - EDGE;
    this.inPowder = over > 0 && this.grounded;
    this.dropOff(off);
    if (over > 0) this.x -= Math.sign(off) * over * (1 - Math.exp(-20 * dt));

    this.collide();
    if (!this.crashed) {
      this.fly(dt);
      this.act(dt);
    }

    if (this.combo > 0) {
      this.comboLeft -= dt / COMBO_TIME;
      if (this.comboLeft <= 0) {
        this.combo = 0;
        this.hooks.event('comboEnd', null, 0);
      }
    }
    this.generate();
  }

  /** Over the edge: the snow goes away under the skis, which is a jump like any other. */
  private dropOff(off: number) {
    const c = nextCliff(this.ps);
    if (this.ps >= c.s || this.s < c.s) return;
    const drop = c.drop * cliffPart(c, off);
    if (drop < 0.5) return;
    if (this.grounded) {
      this.prep = this.prepLeft = 0;
      this.takeOff(CLIFF_VY * (drop / c.drop), true);
      this.hooks.event('launch', null, 0);
    }
    this.big = true;
    this.alt += drop;
    // Nothing in between to show: the ground is not the same on both sides.
    this.px = this.x; this.ps = this.s; this.palt = this.alt;
    this.over = c;
    this.cliffCount++;
  }

  private fly(dt: number) {
    if (this.grounded) return;
    this.airTime += dt;
    this.vy -= GRAVITY * dt;
    this.alt += this.vy * dt;
    // A hop can also come down on a ramp.
    if (this.alt <= this.rampAlt && this.vy < 0) {
      this.alt = this.rampAlt;
      this.touchdown();
    }
  }

  // --- Sliding ---------------------------------------------------------------

  /** Height of the top of a line, from its start (-hw) to its end (hw). */
  private topOf(e: Ent, along: number) {
    return e.h - e.dip * clamp(0.5 - along / (2 * e.hw), 0, 1);
  }

  /** Gets on a rail or a fence: coming down on it, or straight from the snow where it starts low. */
  private grabs(e: Ent) {
    const cos = Math.cos(e.turn), sin = Math.sin(e.turn), dx = this.x - e.x, ds = this.s - e.s;
    const along = dx * cos + ds * sin, aside = dx * sin - ds * cos;
    if (Math.abs(aside) > GRAB_SIDE || along < -e.hw - e.r - SKIER_R - 0.1 || along > e.hw - 0.1) return false;
    if (Math.abs(this.heading - (Math.PI / 2 - e.turn)) > GRAB_TURN) return false;
    const top = this.topOf(e, along);
    if (this.grounded ? top > STEP_UP || this.alt > STEP_UP : this.vy > 0 || this.alt > top + GRAB_OVER || this.alt < top - GRAB_UNDER) return false;
    if (!this.grounded) this.touchdown(); // tricks done on the way count, and unfinished ones hurt
    this.prep = this.prepLeft = 0;
    this.rest = 0.08;
    this.vy = 0;
    this.riding = e;
    this.slid = 0;
    this.lastNear = e.group;
    e.passed = true;
    if (e.group !== this.lastRail) {
      this.lastRail = e.group;
      this.grindCount++;
      this.bumpCombo();
    }
    this.hooks.event('grind', e, 0);
    return true;
  }

  /** One step along it. The line leads: steering only matters again after getting off. */
  private slideOn(e: Ent, dt: number) {
    const cos = Math.cos(e.turn), sin = Math.sin(e.turn), dx = this.x - e.x, ds = this.s - e.s, go = this.speed * dt;
    const along = dx * cos + ds * sin + go, aside = (dx * sin - ds * cos) * Math.exp(-16 * dt);
    this.x = e.x + cos * along + sin * aside;
    this.s = e.s + sin * along - cos * aside;
    this.slid += go;
    const way = Math.PI / 2 - e.turn;
    this.heading = this.lateHeading = way + (this.heading - way) * Math.exp(-14 * dt);
    this.turnRate = this.lateRate = 0;
    const top = this.topOf(e, along);
    this.alt = top + (this.alt - top) * Math.exp(-30 * dt);
    if (this.combo > 0) this.comboLeft = 1;
    if (along < e.hw) return;

    // On to the next length of it, if there is one.
    const endX = e.x + cos * e.hw, endS = e.s + sin * e.hw;
    for (const i of this.live) {
      const o = this.ents[i];
      if (o === e || !o.ride || o.group !== e.group) continue;
      if (Math.hypot(o.x - Math.cos(o.turn) * o.hw - endX, o.s - Math.sin(o.turn) * o.hw - endS) > 0.3) continue;
      o.passed = true;
      this.riding = o;
      return;
    }
    if (this.prepLeft > 0) this.pop(); // a tap at the very last moment is still a trick
    else this.takeOff(SLIDE_DROP, false);
  }

  /** Off the line, however it was: this is when it pays. */
  private getOff() {
    const { riding, slid } = this;
    if (!riding) return;
    this.riding = null;
    if (slid > 3) this.stale = 0; // whatever comes next is something new
    this.boost(Math.min(2.4, slid * 0.12));
    const bonus = Math.round(slid * SLIDE_POINTS) * this.multiplier;
    this.points += bonus;
    this.hooks.event('grindEnd', riding, bonus);
  }

  // --- Tricks ----------------------------------------------------------------

  /** Seconds until the skis touch the snow again. */
  get airLeft() {
    return this.grounded ? 0 : (this.vy + Math.sqrt(this.vy * this.vy + 2 * GRAVITY * this.alt)) / GRAVITY;
  }

  /** On the snow: hop with a small trick. In the air from a ramp: add a trick to the jump. */
  tap(steer: number) {
    if (this.crashed) return;
    // One trick per hop: an extra tap up there is ignored rather than punished.
    if (!this.grounded && !this.big && this.airLeft > TAP_MEMORY) return;
    this.tapLeft = this.onRamp || (!this.grounded && this.big) ? 9 : TAP_MEMORY;
    this.tapSteer = steer;
  }

  private act(dt: number) {
    this.stale = Math.max(0, this.stale - dt / STALE_TIME);
    this.rest = Math.max(0, this.rest - dt);
    this.wobble = Math.max(0, this.wobble - dt / WOBBLE_TIME);
    if (this.tapLeft > 0) this.tapLeft -= dt;

    if (this.prepLeft > 0 && this.grounded) {
      this.prepLeft -= dt;
      if (this.prepLeft <= 0) this.pop();
      return;
    }
    this.prep = this.prepLeft = 0;

    if (!this.grounded) {
      if (this.trick >= 0) {
        this.trickT += dt;
        if (this.trickT < this.trickLen) return;
        this.landed.push(this.trick);
        this.trick = Trick.None;
      }
      if (this.big && this.tapLeft > 0) {
        this.tapLeft = 0;
        if (this.airLeft > 0.1) this.startTrick(this.pickTrick());
      }
      return;
    }
    if (this.tapLeft > 0 && !this.onRamp && this.rest <= 0 && this.wobble <= 0) {
      this.tapLeft = 0;
      this.prepLeft = HOP_PREP;
      this.prep = 1;
    }
  }

  private pop() {
    this.prep = this.prepLeft = 0;
    this.takeOff(HOP, false);
    this.fresh = Math.max(0, 1 - this.stale * 0.7);
    this.stale = Math.min(2, this.stale + 1);
    this.hooks.event('hop', null, 0);
    this.startTrick(this.pickTrick());
  }

  private takeOff(vy: number, big: boolean) {
    this.getOff();
    this.grounded = false;
    this.big = big;
    this.vy = vy;
    this.airTime = 0;
    this.landed.length = 0;
    this.trick = Trick.None;
  }

  /**
   * Leaning decides: turning hard asks for a spin to that side. Otherwise it is a
   * surprise, never the same twice in a row, and never a flip that cannot be
   * finished: with too little air left only small tricks remain, and landing in
   * the middle of one of those is a wobble.
   */
  private pickTrick(): Trick {
    const lean = Math.abs(this.tapSteer) > 0.4 ? this.tapSteer : Math.abs(this.heading) > 0.3 ? this.heading : 0;
    this.trickDir = lean ? Math.sign(lean) : this.trickRand() < 0.5 ? -1 : 1;
    if (lean && this.lastTrick !== Trick.Spin) return Trick.Spin;
    const left = this.airLeft;
    const fits = (t: Trick) => {
      const len = this.big ? TRICKS[t].air : TRICKS[t].hop;
      return len > 0 && t !== this.lastTrick && len * (DONE + 0.04) <= left;
    };
    if (this.big && fits(Trick.Tornado) && this.trickRand() < (this.combo >= 4 ? 0.28 : 0.1)) return Trick.Tornado;
    let count = 0;
    let chosen: Trick = Trick.None;
    for (let t = Trick.Spin as Trick; t < Trick.Tornado; t = (t + 1) as Trick) {
      // Big air deserves flips more often than poses.
      const weight = !fits(t) ? 0 : t >= Trick.Back ? 2 : 1;
      count += weight;
      if (weight && this.trickRand() * count < weight) chosen = t;
    }
    if (chosen >= 0) return chosen;
    return this.lastTrick === Trick.Grab ? Trick.Eagle : Trick.Grab;
  }

  private startTrick(t: Trick) {
    this.trick = this.lastTrick = t;
    this.trickT = 0;
    this.trickLen = this.big ? TRICKS[t].air : TRICKS[t].hop;
    this.hooks.event('trick', null, t);
  }

  private touchdown() {
    const done = this.trick >= 0 ? this.trickT / this.trickLen : 0;
    if (this.trick >= 0 && done >= DONE) this.landed.push(this.trick);
    const botched = this.trick >= 0 && done > FORGIVEN && done < DONE;
    this.trick = Trick.None;
    this.grounded = true;
    const { over } = this;
    this.over = null;
    const wide = over ? Math.abs(this.x - lineAt(over, this.s)) : 0;
    this.landing = !over ? 'none' : wide <= over.half + 0.1 ? 'zone' : 'deep';
    if (this.big) this.tapLeft = 0;
    this.rest = HOP_REST;

    if (botched) {
      this.landed.length = 0;
      this.wobble = 1;
      this.speed *= 0.68;
      this.burst = 0;
      this.flow *= 0.5;
      this.combo = 0;
      this.hooks.event('wobble', null, 0);
      return;
    }
    let base = 0;
    for (const t of this.landed) base += this.big ? TRICKS[t].airPoints : TRICKS[t].hopPoints;
    this.trickCount += this.landed.length;
    if (this.big) {
      const isDeep = this.landing === 'deep';
      if (!isDeep) base += this.airTime * 40;
      // The middle of a narrow zone is worth the most.
      if (over && !isDeep) base += 30 + 40 * (1 - Math.min(1, wide / over.half));
      if (this.landed.length > 1) base *= 1.35;
      this.boost(this.landed.reduce<number>((sum, t) => sum + TRICKS[t].boost, 0) * (this.landed.length > 1 ? 1.25 : 1));
      if (this.landed.length) this.bumpCombo();
      if (isDeep) {
        // Up to the knees: no fall, but the speed is gone.
        this.speed *= 0.66;
        this.burst = 0;
        this.flow *= 0.5;
        this.deep = 0.9;
      } else this.bumpCombo();
      if (this.landing === 'zone') this.zoneCount++;
    } else {
      base *= this.fresh;
      // Hopping over and over does not make anyone faster.
      if (this.landed.length && this.fresh > 0.6) this.boost(HOP_BOOST * this.fresh);
      // Hops start a combo and stretch it, but only near misses and ramps take it far.
      if (this.landed.length && this.fresh > 0.8) {
        if (this.combo < HOP_COMBO) this.bumpCombo();
        else this.comboLeft = Math.min(1, this.comboLeft + 0.3);
      }
    }
    const bonus = Math.round(base) * this.multiplier;
    this.points += bonus;
    this.hooks.event('land', null, bonus);
  }

  private boost(amount: number) {
    this.burst = Math.min(BURST_MAX, this.burst + amount);
    this.flow += amount * FLOW_SHARE * (1 - this.flow / FLOW_MAX);
  }

  private bumpCombo() {
    this.combo++;
    this.comboLeft = 1;
    if (this.combo > this.bestCombo) this.bestCombo = this.combo;
    return this.multiplier;
  }

  private collide() {
    this.rampAlt = 0;
    this.onIce = false;
    let leftRamp: Ent | null = null;
    for (let i = this.live.length - 1; i >= 0; i--) {
      const e = this.ents[this.live[i]];
      if (e.pace) {
        moverAt(e, this.s, this.spot);
        e.x = this.spot.x;
        e.s = this.spot.s;
        if (e.hl) e.lean = centerSlope(e.s);
      }
      const ds = this.s - e.s;
      if (ds > this.keep) {
        e.alive = false;
        this.hooks.despawn(e);
        this.free.push(e.slot);
        this.live[i] = this.live[this.live.length - 1];
        this.live.pop();
        continue;
      }
      if (ds < -4 || ds > 6 || e.passed) continue;
      const aside = this.x - e.x - e.lean * ds, dx = Math.abs(aside);

      if (e.kind === Kind.Gem) {
        if (Math.abs(ds) < 0.9 && dx < 1.15 && Math.abs(this.alt + 0.7 - e.alt) < 1.5) {
          e.passed = true;
          this.gemRun++;
          if (this.combo > 0) this.comboLeft = Math.min(1, this.comboLeft + 0.12);
          const value = 5 * this.multiplier;
          this.points += value;
          this.hooks.event('gem', e, value);
        } else if (ds > 1) {
          e.passed = true;
          this.gemRun = 0;
        }
        continue;
      }

      if (e.kind === Kind.Ramp) {
        if (dx < e.hw) {
          if (ds >= 0 && ds < RAMP_LEN) this.rampAlt = RAMP_H * Math.pow(ds / RAMP_LEN, 1.35);
          else if (this.grounded && ds >= RAMP_LEN && this.alt > RAMP_H * 0.6) leftRamp = e;
        }
        continue;
      }

      if (e.kind === Kind.Ice) {
        if (this.grounded && dx < e.hw && Math.abs(ds) < e.hl) this.onIce = true;
        continue;
      }

      const reach = e.r + SKIER_R;
      if (e.kind === Kind.Snowman) {
        if (Math.hypot(dx, ds) < reach && this.alt < e.h) {
          e.passed = true;
          const value = SMASH_POINTS * this.bumpCombo();
          this.points += value;
          this.hooks.event('smash', e, value);
        } else if (ds > 1.5) e.passed = true;
        continue;
      }

      if (e.ride && (this.riding || (!this.shield && this.grabs(e)))) continue;

      // A fence is a line at an angle; everything else is upright boxes with round corners.
      const cos = Math.cos(e.turn), sin = Math.sin(e.turn), isAngled = isLine(e.kind);
      const gapX = Math.max(0, (isAngled ? Math.abs(aside * cos + ds * sin) : dx) - e.hw);
      const gapS = isAngled ? Math.abs(ds * cos - aside * sin) : Math.max(0, Math.abs(ds) - e.hl);
      const gap = Math.hypot(gapX, gapS);
      e.close = Math.min(e.close, gap);
      if (gap < reach) {
        if (this.shield > 0) this.shield = Math.max(this.shield, 0.15); // not while still inside
        else if (this.alt >= e.h) e.over = true;
        else {
          this.crashed = true;
          this.crashedInto = e;
          this.hooks.event('crash', e, 0);
          return;
        }
      } else if (ds > reach + e.hl) {
        e.passed = true;
        if (this.shield > 0 || (e.group && e.group === this.lastNear)) continue;
        if ((e.close < reach + 0.6 && this.alt < e.h) || e.over) {
          this.lastNear = e.group;
          this.nearCount++;
          const bonus = 20 * this.bumpCombo();
          this.points += bonus;
          this.hooks.event(e.over ? 'over' : 'near', e, bonus);
        }
      }
    }
    this.onRamp = this.grounded && this.rampAlt > 0;
    if (this.grounded && !this.riding) {
      if (leftRamp) {
        leftRamp.passed = true;
        this.takeOff(LAUNCH, true);
        this.hooks.event('launch', leftRamp, 0);
      } else {
        // Ease on and off the wedge so entering from the side does not pop.
        const { rampAlt } = this;
        this.alt = rampAlt > this.alt ? Math.min(rampAlt, this.alt + 9 * STEP) : Math.max(rampAlt, this.alt - 6 * STEP);
      }
    }
  }

  // --- Course ----------------------------------------------------------------
  //
  // The piste is made of pieces: rows of pines and low fences that leave a way through,
  // each a whole of its own, with clear snow in between. A piece first lays its part of
  // the safe line and then puts everything else around it.

  private get tip() { return this.way[this.way.length - 1]; }

  private pathAt(s: number) {
    const { way } = this;
    let k = way.length - 2;
    while (k > 0 && way[k].s > s) k--;
    const a = way[k], b = way[k + 1];
    return mix(a.p, b.p, clamp((s - a.s) / (b.s - a.s), 0, 1));
  }

  private add(kind: Kind, off: number, s: number, scale = 1, rot = 0, alt = 0, more?: Partial<Ent>) {
    if (this.goal && (more?.meet ?? s) > this.goal - 8) return null; // room to arrive
    this.laid++;
    const slot = this.free.pop();
    if (slot === undefined) return null;
    const e = this.ents[slot];
    const shape = SHAPE[kind];
    e.serial = this.laid;
    e.kind = kind;
    e.x = centerX(s) + off;
    e.s = s;
    e.alt = alt;
    e.r = shape.r * (kind === Kind.Pine ? 1 : scale);
    e.hw = shape.hw * (kind === Kind.Ice ? scale : 1);
    e.hl = (shape.hl ?? 0) * scale;
    e.pace = e.turn = e.group = e.dip = 0;
    e.ride = false;
    e.lean = kind === Kind.Ramp || kind === Kind.Ice || kind === Kind.Cat ? centerSlope(s) : 0;
    e.h = shape.h * scale;
    e.scale = scale;
    e.rot = rot;
    e.alive = true;
    e.passed = e.over = false;
    e.close = Infinity;
    if (more) Object.assign(e, more);
    if (e.pace) moverAt(e, this.s, e);
    this.live.push(slot);
    this.hooks.spawn(e);
    return e;
  }

  /** One more node of the safe line, as near to the wished offset as anyone can ski. */
  private go(gap: number, wish: number) {
    const { s: from, p } = this.tip, s = from + gap, d = difficulty(from);
    const reach = mix(0.36, 0.55, d), limit = EDGE - 1.1;
    // The piste already takes part of what the skier can steer.
    const lane = (centerX(s) - centerX(from)) / gap;
    let next = clamp(wish, p - gap * reach, p + gap * reach);
    next = clamp(next, p + gap * (-STEEPEST - lane), p + gap * (STEEPEST - lane));
    next = clamp(next, -limit, limit);
    // On the way to a cliff the safe line drifts to where it goes over, and then follows it.
    const c = nextCliff(from + 0.5);
    if (from > c.start - 0.5) next = lineAt(c, s) - centerX(s);
    else {
      const there = lineAt(c, c.start) - centerX(c.start);
      const room = Math.max(0, c.start - s) * 0.65 * Math.min(reach, STEEPEST - Math.abs(centerSlope(s)));
      next = clamp(next, there - room, there + room);
    }
    this.way.push({ s, p: next });
    if (this.way.length > 32) this.way.shift();
    this.lay(s, centerX(s) + next);
    return next;
  }

  /**
   * How far from the safe line the middle of something has to be at s. Nobody turns on the
   * spot: the sharper and faster the bend, the more room it gets, also a little before and after.
   */
  private berth(s: number, r: number) {
    const pace = coursePace(s), { way } = this;
    let steep = 0, bend = 0;
    for (let k = 1; k < way.length; k++) {
      const a = way[k - 1], b = way[k], c = way[k + 1], slope = (b.p - a.p) / (b.s - a.s);
      if (s > a.s - 1.5 && s < b.s + 1.5) steep = Math.max(steep, Math.abs(slope + centerSlope(s)));
      if (!c) break;
      const past = s - b.s, share = past < 0 ? 1 + past / (pace * 0.45) : 1 - past / (pace * 0.6);
      if (share > 0) bend = Math.max(bend, share * Math.abs((c.p - b.p) / (c.s - b.s) - slope));
    }
    return (r + SKIER_R + mix(1.5, 0.6, difficulty(s)) - (this.isWide ? 0 : 0.15 * depth(s))) * Math.hypot(1, steep) + bend * pace * 0.052;
  }

  /** Half of an opening, from the safe line to the middle of the nearest trunk. */
  private gate(s: number) {
    const d = difficulty(s), half = this.isWide ? mix(3.6, 3, d) : mix(3.4, 2.2, d) - 0.2 * lateness(s) - 0.4 * depth(s);
    return Math.max(half, this.berth(s, SHAPE[Kind.Pine].r));
  }

  private tree(off: number, s: number, size: number, group: number) {
    if (Math.abs(off) > EDGE - 0.25) return;
    // Between two flags, so that both can be seen.
    if (Math.abs(off) > 5.2) s = (Math.floor(s / FLAG_ROW) + 0.5) * FLAG_ROW;
    const { r } = SHAPE[Kind.Pine];
    if (underArch(s) || Math.abs(off - this.pathAt(s)) < this.berth(s, r) - 0.02 || this.tracked(off, s, r)) return;
    this.add(Kind.Pine, off, s, size * (0.93 + this.rand() * 0.14), this.rand() * 6.28, 0, { group });
  }

  /** A length of low fence between two points. */
  private rail(off0: number, s0: number, off1: number, s1: number, group: number) {
    const s = (s0 + s1) / 2, x0 = centerX(s0) + off0, x1 = centerX(s1) + off1, off = (x0 + x1) / 2 - centerX(s);
    if (Math.max(Math.abs(off0), Math.abs(off1)) > EDGE + 0.05) return;
    if (underArch(s) || this.tracked(off, s, 1)) return;
    const need = this.berth(s, SHAPE[Kind.Fence].r);
    for (const k of [0, 0.5, 1]) if (Math.abs(mix(off0, off1, k) - this.pathAt(mix(s0, s1, k))) < need) return;
    const hw = Math.hypot(x1 - x0, s1 - s0) / 2, turn = Math.atan2(s1 - s0, x1 - x0);
    this.add(Kind.Fence, off, s, 1, 0, 0, { group, turn, hw, hl: hw * Math.abs(Math.sin(turn)) });
  }

  /** A row of pines, or of low fences with pines, from one point to another. The first one always is a tree. */
  private hedge(off0: number, s0: number, off1: number, s1: number, look: Look, group = ++this.groups) {
    const long = Math.hypot(off1 - off0, s1 - s0);
    if (long < 0.5) { this.tree(off0, s0, 0.95, group); return; }
    const n = Math.max(1, Math.round(long / (look === 'pines' ? 1.72 : 2.1)));
    const at = (k: number): [number, number] => [mix(off0, off1, k / n), mix(s0, s1, k / n)];
    for (let k = 0; k <= n; k++) {
      const [off, s] = at(k);
      // Taller towards the forest, so that the row points to the way through.
      if (look === 'pines' || k % 2 === 0) this.tree(off, s, k === 0 ? 0.9 : 0.95 + 0.25 * (k / n), group);
      if (look === 'fence' && k < n) this.rail(off, s, ...at(k + 1), group);
    }
  }

  /** A row across the piste, from the way through out to the forest on one side. */
  private wing(s: number, side: number, look: Look) {
    const from = this.pathAt(s) + side * this.gate(s), to = side * (EDGE - 0.35);
    if ((to - from) * side < -0.3) return;
    const long = (to - from) * side;
    if (long < 3.4) {
      // Too short for a row: a small wood reads better.
      const group = ++this.groups;
      for (const [out, down] of [[0, 0], [1.75, -0.7], [0.8, 1.8], [2.6, 1.3]]) if (out <= long + 0.3) this.tree(Math.min(Math.abs(to), Math.abs(from + side * out)) * side, s + down, 1 + 0.1 * out, group);
      return;
    }
    // The far end stands a little further up: it leads towards the opening.
    this.hedge(from, s, to, s - 0.3 * long, look);
  }

  private look(): Look { return this.rand() < 0.5 ? 'pines' : 'fence'; }

  private gems(from: number, to: number, count: number) {
    for (let i = 0; i < count; i++) {
      const s = mix(from, to, count > 1 ? i / (count - 1) : 0);
      this.add(Kind.Gem, this.pathAt(s), s, 1, i * 0.5, 0.9);
    }
  }

  /** Snowmen to run through: one, or a few in a line, beside the safe line and with nothing solid near. */
  private treat(from: number, to: number) {
    const count = Math.min([1, 1, 1, 2, 3][Math.floor(this.rand() * 5)], 1 + Math.floor((to - from) / 3.4));
    if (to < from) return;
    const side = this.rand() < 0.5 ? -1 : 1, away = 1 + this.rand() * 1.5, first = mix(from, to - (count - 1) * 3.4, this.rand());
    for (let i = 0; i < count; i++) {
      const s = first + i * 3.4, off = clamp(this.pathAt(s) + side * away, 1 - EDGE, EDGE - 1);
      if (underArch(s, 6) || this.tracked(off, s, 0.7)) continue;
      const x = centerX(s) + off;
      if (this.live.some((i) => {
        const o = this.ents[i];
        return (o.kind < Kind.Snowman || o.kind === Kind.Ramp) && !o.pace && Math.hypot(o.x - x, o.s - s) < 3 + o.hw;
      })) continue;
      this.add(Kind.Snowman, off, s, 0.9 + this.rand() * 0.2, this.rand() * 6.28);
    }
  }

  // Each piece tells whether it found room before the limit. If it did not, nothing has changed.

  /** Openings between two groups of trees, each a little to one side of the one before. */
  private gates(limit: number) {
    const { s, p } = this.tip, v = coursePace(s), d = difficulty(s), gap = v * (mix(1.2, 0.86, d) - 0.14 * lateness(s) - 0.12 * depth(s));
    const count = Math.min(2 + Math.floor(this.rand() * (2 + 1.5 * lateness(s))), Math.floor((limit - s - v * 0.4) / gap));
    if (count < 1) return false;
    let at = p;
    const look = this.look();
    for (let i = 0; i < count; i++) {
      this.side = Math.abs(at) > 3 ? -Math.sign(at) : this.rand() < 0.7 ? -this.side : this.side;
      at = this.go(gap, at + this.side * mix(2.4, 5.6, this.rand()));
    }
    const doors = this.way.slice(-count).map((n) => n.s);
    this.go(v * 0.4, at);
    for (const door of doors) {
      for (const side of [-1, 1]) this.wing(door, side, look);
      this.gems(door - 1.2, door + 1.8, 2);
    }
    return true;
  }

  /** Walls from one side and from the other in turn. */
  private slalom(limit: number) {
    const { s } = this.tip, v = coursePace(s), d = difficulty(s), gap = v * (mix(1.18, 0.74, d) - 0.08 * lateness(s) - 0.1 * depth(s));
    const count = Math.min(4 + Math.floor(this.rand() * (2 + 2 * lateness(s))), Math.floor((limit - s - v * 0.4) / gap));
    if (count < 3) return false;
    const look = this.look(), doors: [number, number][] = [];
    for (let i = 0; i < count; i++) {
      this.side = -this.side;
      this.go(gap, this.side * mix(2.2, 4.4, this.rand()));
      doors.push([this.tip.s, this.side]);
    }
    this.go(v * 0.4, this.tip.p);
    for (const [door, side] of doors) {
      this.wing(door, -side, look);
      this.gems(door, door, 1);
    }
    return true;
  }

  /** Two long rows that close in on an opening. */
  private funnel(limit: number) {
    const { s, p } = this.tip, v = coursePace(s), long = v * mix(0.95, 0.7, difficulty(s));
    const rest = v * mix(0.6, 0.3, difficulty(s));
    if (s + rest + long + v * 0.4 > limit) return false;
    this.go(rest, p * 0.6);
    const mouth = this.tip.s;
    const at = this.go(long, (this.rand() * 2 - 1) * 4), door = this.tip.s;
    this.go(v * 0.4, at);
    const look = this.look();
    for (const side of [-1, 1]) this.hedge(at + side * this.gate(door), door, side * (EDGE - 0.35), mouth, look);
    this.gems(door - 4, door + 2, 3);
    return true;
  }

  /** One long row that leads from one side of the piste to the other, once or several times in turn. */
  private diagonal(limit: number) {
    const { s } = this.tip, v = coursePace(s), d = difficulty(s), long = v * (mix(1.25, 0.92, d) - 0.14 * lateness(s) - 0.13 * depth(s));
    const count = Math.min(1 + Math.floor(this.rand() * (1.6 + 1.4 * lateness(s))), Math.floor((limit - s - v * 0.4) / long));
    if (count < 1) return false;
    const look = this.look(), ends: [number, number][] = [];
    for (let i = 0; i < count; i++) {
      this.side = -this.side;
      this.go(long, this.side * mix(3, 4.6, this.rand()));
      ends.push([this.tip.s, this.side]);
    }
    this.go(v * 0.4, this.tip.p);
    for (const [end, side] of ends) {
      this.hedge(this.pathAt(end) - side * this.gate(end), end, -side * (EDGE - 0.35), end - long * 0.62, look);
      this.gems(end - 3, end + 1.5, 2);
    }
    return true;
  }

  /** A small wood in the middle of the piste: either side is good. */
  private island(limit: number) {
    const { s, p } = this.tip, v = coursePace(s), d = difficulty(s);
    const rest = v * (mix(0.95, 0.72, d) - 0.06 * lateness(s) - 0.12 * depth(s)), long = Math.min(17, v * mix(0.5, 0.62, d));
    const count = Math.min(1 + Math.floor(this.rand() * (1.4 + 1.4 * lateness(s))), Math.floor((limit - s - v * 0.4) / (rest + long)));
    if (count < 1) return false;
    const woods: number[][] = [];
    let side = p > 0 ? 1 : -1;
    for (let i = 0; i < count; i++) {
      const half = this.isWide ? 0.95 : 1.1 + this.rand() * 0.6, mid = -side * this.rand() * 0.9;
      const at = this.go(rest, mid + side * (half + 3.1));
      const from = this.tip.s;
      this.go(long, at);
      woods.push([from, mid, half]);
      side = -side;
    }
    this.go(v * 0.4, this.tip.p);
    const look = this.look();
    for (const [from, mid, half] of woods) {
      const group = ++this.groups, rows = Math.round(long / 1.9);
      for (let i = 0; i <= rows; i++) {
        const wide = half * Math.sin((Math.PI * (i + 0.35)) / (rows + 0.7)), at = from + (i / rows) * long;
        if (wide < 0.7) this.tree(mid, at, 1.05, group);
        else for (const k of [-1, 1]) this.tree(mid + k * wide, at + k * 0.3, 1 + 0.2 * this.rand(), group);
      }
      // A small fence at the tip parts the way.
      if (look === 'fence') for (const k of [-1, 1]) this.rail(mid, from - 2.1, mid + k * 1.25, from - 0.5, group);
      this.gems(from + long * 0.3, from + long * 0.7, 3);
    }
    return true;
  }

  /** Two rows down the piste that part it in three. With more people, one row and two ways. */
  private avenue(limit: number) {
    const { s, p } = this.tip, v = coursePace(s), d = difficulty(s), rest = v * mix(1, 0.75, d), long = v * mix(0.5, 0.8, d);
    if (s + rest + long + v * 0.4 > limit) return false;
    const lanes = this.isWide ? [-3.7, 3.7] : [-4.75, 0, 4.75], rows = this.isWide ? [0] : [-2.45, 2.45];
    const near = lanes.filter((x) => Math.abs(x - p) < rest * mix(0.34, 0.5, d));
    const lane = near.length ? near[Math.floor(this.rand() * near.length)] : lanes[1];
    if (Math.abs(this.go(rest, lane) - lane) > 0.4) { this.go(v * 0.3, this.tip.p); return true; }
    const from = this.tip.s;
    this.go(long, lane);
    this.go(v * 0.4, lane);
    const look = this.look();
    for (const row of rows) this.hedge(row, from, row, from + long, look);
    this.gems(from + 2, from + long - 2, 3);
    return true;
  }

  /** A path through the forest, with trees on both sides. It gets longer further down. */
  private lane(limit: number) {
    const { s, p } = this.tip, v = coursePace(s), d = difficulty(s), late = lateness(s), step = v * 0.4;
    const rest = v * mix(1, 0.72, d);
    const steps = Math.min(3 + Math.floor(this.rand() * 2 + 2 * late), Math.floor((limit - s - rest - v * 0.4) / step));
    if (steps < 2) return false;
    let at = this.go(rest, p + (this.rand() * 2 - 1) * 4);
    const from = this.tip.s;
    if (Math.abs(at) > 1) this.side = -Math.sign(at);
    for (let i = 0; i < steps; i++) {
      at = this.go(step, at + this.side * mix(0.5, 1.7, this.rand()) * (0.6 + 0.4 * late));
      if (Math.abs(at) > 3 || this.rand() < 0.2) this.side = -this.side;
    }
    const to = this.tip.s;
    this.go(v * 0.4, at);
    const look = this.look();
    for (const side of [-1, 1]) {
      this.wing(from, side, look);
      const space = look === 'pines' ? 2.8 : 2.2, n = Math.floor((to - from) / space);
      let group = ++this.groups, off = this.pathAt(from) + side * this.gate(from), was = from;
      for (let i = 1; i <= n; i++) {
        const s = from + i * space, next = this.pathAt(s) + side * this.gate(s);
        if (i % 5 === 0) group = ++this.groups;
        if (look === 'fence') this.rail(off, was, next, s, group);
        if (look === 'pines' || i % 2 === 0 || i === n) this.tree(next, s, 1 + 0.2 * this.rand(), group);
        off = next;
        was = s;
      }
    }
    this.gems(from + 2, to - 2, Math.min(5, steps + 1));
    return true;
  }

  // Set pieces: one thing at a time, with room around it.

  private ramp(limit: number) {
    const { s: from, p } = this.tip, v = coursePace(from), s = from + v * 0.75;
    const end = s + 14 + coursePace(s) * 1.4;
    if (end > limit) return false;
    const at = clamp(p, -3.6, 3.6) || this.side;
    const safe = Math.abs(at) < 1.2 ? Math.sign(at) * 1.8 : at;
    if (!this.aimRamp(s, safe)) return false;
    this.go(s - from, safe);
    const logs = s + Math.max(11, v * 0.6);
    this.go(logs - s, this.tip.p);
    this.go((end - logs) / 2, this.tip.p);
    this.go((end - logs) / 2, this.tip.p);
    this.add(Kind.Ramp, this.laneX, s);
    // The piste bends a little: the arc of the flight stays on the straight line of the jump.
    for (let i = 0; i < 6; i++) {
      const t = 0.1 + i * 0.14, gs = s + RAMP_LEN + (v - 1) * t;
      this.add(Kind.Gem, this.laneAt(gs), gs, 1, i * 0.5, RAMP_H + LAUNCH * t - 0.5 * GRAVITY * t * t + 0.8);
    }
    // Something worth jumping over, with the safe line as the way round.
    const { hw, r } = SHAPE[Kind.Log], group = ++this.groups, side = Math.sign(this.laneX - safe);
    const near = this.pathAt(logs) + side * (this.berth(logs, r) + hw + (this.isWide ? 1 : 0));
    for (let off = side * (EDGE - hw - 0.1); (off - near) * side >= 0; off -= side * 3) {
      this.add(Kind.Log, off, logs, 1, this.rand() * 6.28, 0, { group });
    }
    return true;
  }

  /**
   * A rail, or a fence with no trees in it: something to slide along. Mostly to one side of the
   * piste, with the safe line beside it. Rails start down on the snow; a fence takes a hop.
   */
  private rails(limit: number, debut: boolean) {
    const { s, p } = this.tip, v = coursePace(s), late = lateness(s);
    const isRail = debut || this.rand() < 0.68, count = isRail && !debut && this.rand() < 0.2 + 0.4 * late ? 2 : 1;
    const rest = v * 0.8, n = Math.round((v * mix(0.6, 1.2, this.rand()) * (count > 1 ? 0.75 : 1)) / 2.2), long = n * 2.2, gap = v * 0.55, after = v * 0.75;
    if (s + rest + long * count + gap * (count - 1) + after > limit) return false;
    // One in five stays near the middle.
    const wish = this.rand() < 0.5 ? -1 : 1, spot = wish * (this.rand() < 0.2 ? this.rand() * 0.8 : mix(2.6, 5.2, this.rand()));
    this.go(rest, spot - wish * 2.8);
    const from = this.tip.s, to = from + long * count + gap * (count - 1);
    this.go(to - from, this.tip.p + (p - this.tip.p) * 0.15);
    this.go(after, this.tip.p * 0.8);
    const kind = isRail ? Kind.Rail : Kind.Fence, away = Math.max(2.6, this.berth(from, SHAPE[kind].r) + 0.4, this.berth(to, SHAPE[kind].r) + 0.4);
    let end = 0;
    for (let k = 0; k < count; k++) {
      const start = from + k * (long + gap), group = ++this.groups;
      // The second one may be across the safe line. Whatever is chosen has to fit on the piste.
      const room = (side: number) => RAIL_EDGE - away - Math.max(side * this.pathAt(start), side * this.pathAt(start + long));
      let side = k && this.rand() < 0.6 ? -wish : wish;
      if (room(side) < 0) side = -side;
      if (room(side) < 0) return true;
      // Straight, at an angle, or with a bend halfway, always leaning away from the safe line.
      const shape = Math.floor(this.rand() * 3), lean = shape && Math.min(room(side), long * 0.2, mix(1.2, 2.8, this.rand())), isBack = this.rand() < 0.5;
      const at = (z: number) => {
        const u = clamp((z - start) / long, 0, 1), part = isBack ? 1 - u : u;
        return this.pathAt(z) + side * (away + lean * (shape === 2 ? clamp((part - 0.3) / 0.4, 0, 1) : part));
      };
      for (let i = 0; i < n; i++) {
        const s0 = start + i * 2.2, s1 = s0 + 2.2, mid = (s0 + s1) / 2, x0 = centerX(s0) + at(s0), x1 = centerX(s1) + at(s1);
        if (this.tracked(at(mid), mid, 1)) return true;
        const hw = Math.hypot(x1 - x0, s1 - s0) / 2, turn = Math.atan2(s1 - s0, x1 - x0);
        const e = this.add(kind, (x0 + x1) / 2 - centerX(mid), mid, 1, 0, 0, { group, turn, hw, hl: hw * Math.sin(turn), ride: true, dip: isRail && i === 0 ? SHAPE[kind].h : 0 });
        if (!e) return true;
      }
      end = at(start + long);
      // One in five comes with gems all along it.
      if (this.rand() >= RAIL_GEMS) continue;
      const gems = Math.max(3, Math.round(long / 2));
      for (let i = 0; i < gems; i++) {
        const z = start + mix(1.6, long - 0.6, i / (gems - 1));
        this.add(Kind.Gem, at(z), z, 1, i * 0.5, SHAPE[kind].h + 0.9);
      }
    }
    // Now and then somebody made of snow waits at the end of it.
    if (this.rand() < 0.3) this.add(Kind.Snowman, end * 0.9, to + v * 0.55, 0.9 + this.rand() * 0.2, this.rand() * 6.28);
    return true;
  }

  private ice(limit: number, debut: boolean) {
    const { s: from, p } = this.tip, v = coursePace(from), late = lateness(from), gap = v * 0.8, s = from + gap;
    const count = !debut && this.rand() < 0.2 + late * 0.6 ? 2 : 1, end = s + v * 0.7 * count;
    // The safe line runs straight here: the patch itself is the problem, so it never lies in a turn.
    if (end + v * 0.4 > limit || turning(s - 8, end + 8) > 0.13 || underArch(s, 16, 6)) return false;
    this.go(gap, p * 0.7);
    const spots = [this.tip.s];
    for (let i = 0; i < count; i++) {
      this.go(v * 0.7, this.tip.p + (this.rand() - 0.5) * 1.2);
      if (i + 1 < count) spots.push(this.tip.s);
    }
    for (const at of spots) this.add(Kind.Ice, this.pathAt(at), at, 1.1 + this.rand() * 0.2, this.rand() * 6.28);
    return true;
  }

  /** Low fences right across, open around the safe line. Hopping over them also works. */
  private fences(limit: number, debut: boolean) {
    const { s, p } = this.tip, v = coursePace(s), d = difficulty(s), late = lateness(s), gap = v * mix(1.1, 0.9, d);
    const count = Math.min(debut ? 1 : 1 + Math.floor(this.rand() * (1.4 + 1.8 * late)), Math.floor((limit - s - v * 0.4) / gap));
    if (count < 1) return false;
    let at = p;
    for (let i = 0; i < count; i++) {
      this.side = Math.abs(at) > 2.5 ? -Math.sign(at) : -this.side;
      at = this.go(gap, at + this.side * mix(2, 4.6, this.rand()));
    }
    const doors = this.way.slice(-count).map((n) => n.s);
    this.go(v * 0.4, at);
    for (const door of doors) {
      const half = Math.max(this.isWide ? 3.2 : mix(2.8, 1.7, late), this.berth(door, SHAPE[Kind.Fence].r));
      for (const side of [-1, 1]) {
        const from = this.pathAt(door) + side * half, long = side * EDGE - from, n = Math.round((long * side) / 2.05), group = ++this.groups;
        for (let i = 0; i < n; i++) this.rail(from + (long * i) / n, door, from + (long * (i + 1)) / n, door, group);
      }
      this.gems(door - 1.5, door + 2.5, 2);
    }
    return true;
  }

  /** A snowball or a snowcat, alone on an empty stretch. */
  private rolling(limit: number, kind: Kind) {
    const { s, p } = this.tip, v = coursePace(s), before = kind === Kind.Ball ? v * 2.1 * 0.42 + 6 : 34, after = 20;
    const parts = Math.ceil((before + after) / (v * 0.7)), gap = (before + after) / parts;
    if (s + before + after > limit) return false;
    for (let i = 0; i < parts; i++) this.go(gap, p * 0.5 + (this.rand() * 2 - 1) * 2.4);
    this.launchMover(kind, s + before);
    return true;
  }

  /** Somewhere to breathe. */
  private clearing(limit: number) {
    const { s, p } = this.tip, v = coursePace(s), gap = v * 0.85;
    if (s + gap * 2 > limit) return false;
    this.go(gap, p * 0.5);
    this.go(gap, this.tip.p + (this.rand() * 2 - 1) * 2);
    this.gems(s + 5, s + gap * 2 - 3, 5);
    this.treat(s + 6, s + gap * 1.5);
    return true;
  }

  /** The line over an edge, and the snow around it free. */
  private overCliff(c: Cliff) {
    const v = coursePace(this.tip.s);
    while (this.tip.s < c.end) this.go(v * 0.3, 0);
    this.leadOver(c);
    if (c.a > -9 || c.b < 9 || c.s <= CLIFF_FIRST + 60) return; // there is another way beside it
    // It takes the whole piste: two rows show where it is narrow.
    const door = c.s - 6.5, group = ++this.groups;
    for (const side of [-1, 1]) {
      const from = lineAt(c, door) - centerX(door) + side * (c.half + 2), to = side * (EDGE - 0.35);
      if ((to - from) * side > 0) this.hedge(from, door, to, door - 5, 'fence', group);
    }
  }

  /** Where a jump from the ramp flies: straight on, while the piste may turn under it. */
  private laneAt(s: number) {
    return this.laneX + centerX(this.laneS) + this.laneLean * (s - this.laneS) - centerX(s);
  }

  /** Lines up a ramp at s, if the whole flight and its landing stay well inside the flags. */
  private aimRamp(s: number, safe: number) {
    this.laneS = s;
    this.laneLean = centerSlope(s);
    this.laneX = clamp(safe > 0 ? safe - 5.2 : safe + 5.2, 1.7 - EDGE, EDGE - 1.7);
    const end = s + RAMP_LEN + coursePace(s) * 1.1 + 4;
    for (let at = s - 6; at <= end; at += 4) if (Math.abs(this.laneAt(at)) > EDGE - 1) return false;
    return !underArch(s, 44, 6) && !nearCliff(s - 8, s + 24 + coursePace(s) * 1.4);
  }

  /** Is this spot on the way of something that moves? */
  private tracked(off: number, s: number, half: number) {
    for (const i of this.live) {
      const o = this.ents[i];
      if (!o.pace) continue;
      const d = (s - o.meet) / o.pace;
      if (d < -o.lead - 4 / o.pace || d > 34) continue;
      const at = clamp(o.off + o.drift * Math.max(d, -o.lead), -MOVER_EDGE, MOVER_EDGE);
      if (Math.abs(off - at) < o.hw + o.r + half + 0.35) return true;
    }
    return false;
  }

  /**
   * Sends a snowball or a snowcat down the piste so that it meets the skier at this point,
   * well clear of the safe line and of everything already standing.
   */
  private launchMover(kind: Kind, meet: number): boolean {
    if (underArch(meet, 24, 12)) return false;
    const shape = SHAPE[kind], hl = shape.hl ?? 0, ball = kind === Kind.Ball;
    const pace = ball ? 0.42 : 0.3;
    const lead = ball ? coursePace(meet) * 2.1 : SPAWN_AHEAD + 20;
    // Coming out of a turn the skier needs more of it.
    const room = this.berth(meet, shape.r) + 0.2;
    for (let n = 0; n < 30; n++) {
      const from = this.rand() < 0.5 ? -1 : 1;
      const off = ball ? (this.rand() * 2 - 1) * 4.4 : from * mix(2.4, 4.9, this.rand());
      const drift = ball ? (off - from * MOVER_EDGE) / lead : 0;
      if (ball && Math.abs(off - from * MOVER_EDGE) < 4) continue;
      let open = true;
      for (let d = -12; d <= 12 && open; d++) {
        // In world terms: each of them is at a different point of the same curve.
        const at = meet + pace * d, ds0 = d * (1 - pace);
        const gone = centerX(meet + d) + this.pathAt(meet + d) - centerX(at) - clamp(off + drift * d, -MOVER_EDGE, MOVER_EDGE);
        const dx = Math.max(0, Math.abs(gone - (hl ? centerSlope(at) * ds0 : 0)) - shape.hw);
        const ds = Math.max(0, Math.abs(ds0) - hl);
        open = dx * dx + ds * ds > room * room;
      }
      for (const i of this.live) {
        if (!open) break;
        const o = this.ents[i];
        if (o.kind === Kind.Gem || o.kind === Kind.Ice) continue;
        const d = (o.s - meet) / pace;
        if (d < -lead - 4 / pace) continue;
        const at = clamp(off + drift * Math.max(d, -lead), -MOVER_EDGE, MOVER_EDGE);
        open = Math.abs(o.x - centerX(o.s) - at) > o.hw + o.r + shape.hw + shape.r + 0.35;
      }
      if (open) return this.add(kind, off, meet, 1, this.rand() * 6.28, 0, { pace, meet, off, drift, lead }) !== null;
    }
    return false;
  }

  /** Crystals show the way to the edge, and then the jump itself. */
  private leadOver(c: Cliff) {
    const put = (s: number, alt: number) => this.add(Kind.Gem, lineAt(c, s) - centerX(s), s, 1, s, alt);
    for (let i = 0; i < 4; i++) put(c.s - 12 + i * 3, 0.9);
    const speed = coursePace(c.s) - 1;
    for (let i = 0; i < 5; i++) {
      const t = 0.12 + i * 0.16;
      put(c.s + speed * t, c.drop + CLIFF_VY * t - 0.5 * GRAVITY * t * t + 0.8);
    }
  }

  private lays(piece: Piece, limit: number, debut: boolean): boolean {
    switch (piece) {
      case 'gates': return this.gates(limit);
      case 'slalom': return this.slalom(limit);
      case 'funnel': return this.funnel(limit);
      case 'diagonal': return this.diagonal(limit);
      case 'island': return this.island(limit);
      case 'avenue': return this.avenue(limit);
      case 'lane': return this.lane(limit);
      case 'ramp': return this.ramp(limit);
      case 'rails': return this.rails(limit, debut);
      case 'ice': return this.ice(limit, debut);
      case 'fences': return this.fences(limit, debut);
      case 'ball': return this.rolling(limit, Kind.Ball);
      case 'cat': return this.rolling(limit, Kind.Cat);
      case 'clearing': return this.clearing(limit);
    }
  }

  /** Lays the next piece, or goes on over clear snow to where there is room for one. */
  private piece() {
    const from = this.tip.s, v = coursePace(from), d = difficulty(from), late = lateness(from);
    const cliff = nextCliff(from + 0.5);
    if (from > cliff.start - 0.5) {
      this.overCliff(cliff);
      this.sinceSet = 0;
      return;
    }
    const arch = Math.ceil((from - 2) / ARCH_EVERY) * ARCH_EVERY || ARCH_EVERY, quiet = arch - 12;
    const limit = Math.min(cliff.start, quiet);

    // Clear snow first, less of it the further down. Under an arch it is all there is.
    const clear = v * (mix(0.62, 0.2, d) - 0.1 * late - 0.08 * depth(from)) * (this.isWide ? 1.25 : 1);
    if (from > quiet - 0.5) {
      this.go((arch + 3 - from) / 2, this.tip.p * 0.8);
      this.go(arch + 3 - this.tip.s, this.tip.p * 0.8);
      return;
    }
    const isShort = from + clear > limit - v;
    if (!isShort) this.go(clear, this.tip.p);

    const next = DEBUTS[this.debuts];
    const isDebut = next !== undefined && from > next[1];
    if (!isShort && isDebut && this.lays(next[0], limit, true)) {
      this.debuts++;
      this.last = next[0];
      this.sinceSet = 0;
      return;
    }
    // Always trees between two special things, and somewhere to breathe now and then.
    const wantsSet = this.sinceSet >= 1 && this.rand() < 0.62, isTired = this.sinceRest >= (d < 0.5 ? 3 : 5);
    let open: [Piece, number][] = isTired ? [['clearing', 1]] : (wantsSet ? SETS : WOODS).filter(([p]) => p !== this.last
      && !DEBUTS.slice(this.debuts).some(([later]) => later === p));
    if (!wantsSet && !isTired && late < 0.02) open = open.filter(([p]) => p !== 'lane' && p !== 'slalom');
    while (!isShort && open.length) {
      let r = this.rand() * open.reduce((sum, [, w]) => sum + w, 0);
      const chosen = (open.find(([, w]) => (r -= w) < 0) ?? open[0])[0];
      if (this.lays(chosen, limit, false)) {
        this.last = chosen;
        this.sinceRest = isTired ? 0 : this.sinceRest + 1;
        this.sinceSet = wantsSet ? 0 : this.sinceSet + 1;
        if (this.rand() < 0.35) this.treat(from + v * 0.3, from + clear + v * 0.35);
        return;
      }
      open = open.filter(([p]) => p !== chosen);
      if (!open.length && chosen !== 'gates' && chosen !== 'clearing') open = [['gates', 1]];
    }
    // Not even that fits: clear snow up to the arch or the edge.
    const left = limit - this.tip.s, parts = Math.max(1, Math.ceil(left / (v * 0.8)));
    if (left < 0.5) return;
    for (let i = 0; i < parts; i++) this.go(left / parts, this.tip.p * 0.8);
    if (left > v) this.treat(this.tip.s - left + 5, this.tip.s - v * 0.5);
  }

  private generate() {
    while (this.tip.s < this.s + SPAWN_AHEAD) this.piece();
  }
}
