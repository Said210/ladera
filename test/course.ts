// Plays many runs without graphics to show that the course is always passable
// and that difficulty is reasonable. Run with: npm test
// The parts do not depend on each other, so they run side by side. For fewer seeds or
// a single part: npm test -- 60, npm test -- 300 races
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Sim, Kind, PRACTICE, isLine, SKIER_R, STEP, HALF_WIDTH, centerSlope, centerX, cruiseSpeed, lineAt, moverAt, mulberry, nextCliff, type Ent } from '../src/sim';

type Bot = (sim: Sim, live: Set<Ent>) => number;
type MakeBot = (nodes: number[][], rand: () => number) => Bot;
interface Result { smashed: number; tricks: number; wobbles: number; dist: number; time: number; score: number; combo: number; near: number; into: number; maxLive: number; peak: number; cliffs: number; zones: number }

const SEEDS = Number(process.argv[2] ?? 300);
const MAX_DIST = 8000;
const PARTS = ['line', 'practice', 'same', 'safe', 'fast', 'tricks', 'rails', 'crowd', 'regular', 'regular-hops', 'regular-spam', 'expert', 'expert-hops', 'expert-spam', 'races', 'screen'] as const;
const PART = process.argv[3] as (typeof PARTS)[number] | undefined;
if (!PART) {
  const codes = await Promise.all(PARTS.map((part) => new Promise<number>((done) => {
    const began = performance.now();
    let said = '';
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), String(SEEDS), part]);
    child.stdout.on('data', (text) => { said += text; });
    child.stderr.on('data', (text) => { said += text; });
    child.on('close', (code) => { console.log(`--- ${part}, ${((performance.now() - began) / 1000).toFixed(0)} s\n${said.trimEnd()}`); done(code ?? 1); });
  })));
  console.log(codes.some(Boolean) ? 'FAIL' : 'OK: every seed is passable');
  process.exit(codes.some(Boolean) ? 1 : 0);
}
if (!PARTS.includes(PART)) throw new Error(`No such part: ${PART}. There are ${PARTS.join(', ')}`);
/** What went wrong in this part. */
const wrong: string[] = [];
const expect = (isRight: boolean, what: string) => { if (!isRight) wrong.push(what); };

function play(seed: number, makeBot: MakeBot, maxDist = MAX_DIST): Result {
  const live = new Set<Ent>();
  const nodes: number[][] = [];
  let maxLive = 0;
  let wobbles = 0, peak = 0, smashed = 0;
  const sim = new Sim({
    spawn: (e) => live.add(e), despawn: (e) => live.delete(e), event: (name) => { if (name === 'wobble') wobbles++; else if (name === 'smash') smashed++; },
  });
  sim.tracePath((s, x) => nodes.push([s, x]));
  sim.reset(seed);
  const bot = makeBot(nodes, mulberry(seed ^ 0x5bd1e995));
  while (!sim.crashed && sim.s < maxDist && sim.time < 900) {
    sim.step(bot(sim, live));
    if (sim.liveCount > maxLive) maxLive = sim.liveCount;
    if (sim.speed > peak) peak = sim.speed;
  }
  return {
    dist: sim.s, time: sim.time, score: sim.score, combo: sim.bestCombo, near: sim.nearCount,
    into: sim.crashedInto?.kind ?? -1, maxLive, smashed, tricks: sim.trickCount, wobbles, peak, cliffs: sim.cliffCount, zones: sim.zoneCount,
  };
}

/** What there is to hit, as circles: a fence at an angle is a row of them. */
function* solids(e: Ent): Generator<[x: number, s: number, r: number, hw: number]> {
  if (!isLine(e.kind)) yield [e.x, e.s, e.r, e.hw];
  else for (const k of [-1, -0.5, 0, 0.5, 1]) yield [e.x + k * e.hw * Math.cos(e.turn), e.s + k * e.hw * Math.sin(e.turn), e.r, 0];
}

/** Metres of slope in view below the skier (see ahead in view.ts), less the last bit. */
const sightAhead = (speed: number) => Math.min(36, 21 + Math.max(0, speed - 11) * 0.62);

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

const idle = (): Bot => () => 0;

/** Knows the safe line and only has to ski it, with the real physics. */
const follower = (nodes: number[][]): Bot => {
  let i = 0;
  const at = (s: number) => {
    let k = i;
    while (k < nodes.length - 2 && nodes[k + 1][0] < s) k++;
    const [s0, x0] = nodes[k], [s1, x1] = nodes[k + 1];
    // Between nodes the safe line keeps its place on the piste, so it bends with it.
    const off0 = x0 - centerX(s0), off1 = x1 - centerX(s1), slope = (off1 - off0) / (s1 - s0);
    return { x: centerX(s) + off0 + slope * (s - s0), slope: centerSlope(s) + slope };
  };
  return (sim) => {
    while (i < nodes.length - 2 && nodes[i + 1][0] < sim.s) i++;
    // Turns take about 0.16 s to bite: start them early, and correct any drift.
    const want = Math.atan(at(sim.s + sim.speed * 0.16).slope + 0.3 * (at(sim.s).x - sim.x));
    return Math.max(-1, Math.min(1, want / 0.86));
  };
};

/**
 * Sees only what fits on a phone, takes a while to notice things and to decide
 * (delay), moves the finger late (a third of that), misjudges distances (blur,
 * in metres), gets distracted (slip, per second) and likes to run snowmen over. It is
 * a rough model: use it to compare versions of the course, not to predict real players.
 */
const person = (delay: number, blur: number, slip: number) => (_: number[][], rand: () => number): Bot => {
  const COLS = 30, ROWS = 23, DS = 1.5, REACH = 1.15;
  const width = HALF_WIDTH * 2 - 1.2, dx = width / (COLS - 1);
  const cost = Array.from({ length: ROWS }, () => new Float64Array(COLS));
  let aim = 0, aimS = 0, wait = 0, blind = 0, seen = new Map<Ent, number>();
  const queue: number[] = [];
  const met = { x: 0, s: 0 };
  const lag = Math.round((delay * 0.35) / STEP);
  return (sim, live) => {
    wait -= STEP;
    blind -= STEP;
    if (blind < -1 && rand() < slip * STEP) blind = 0.4;
    if (wait <= 0 && blind <= 0) {
      wait = delay * 0.5;
      const ahead = sim.speed * (delay * 0.35 + 0.1); // people do anticipate their own delay
      const s0 = sim.s + ahead, x0 = sim.x + ahead * Math.tan(sim.heading) * 0.8;
      const left = (s: number) => centerX(s) - HALF_WIDTH + 0.6;
      for (let r = 0; r < ROWS; r++) cost[r].fill(0);
      for (const e of live) {
        if (e.kind > Kind.Snowman || e.passed || e.s < s0 - 1 || e.s > sim.s + sightAhead(sim.speed) - sim.speed * delay) continue;
        if (!seen.has(e)) seen.set(e, (rand() + rand() - 1) * blur);
        // People follow a moving thing with their eyes and judge where they will meet it.
        const at = e.pace ? (moverAt(e, e.meet, met), met) : e;
        const off = seen.get(e)! * (e.pace ? 1.6 : 1), isTreat = e.kind === Kind.Snowman;
        for (const [x, z, radius, hw] of e.pace ? [[at.x, at.s, e.r, e.hw]] : solids(e)) {
          for (let r = 0; r < ROWS; r++) {
            const s = s0 + r * DS;
            if (Math.abs(s - z) > (isTreat ? 0.8 : 1.6 + (e.pace ? e.hl * 1.4 : 0))) continue;
            for (let c = 0; c < COLS; c++) {
              const clear = Math.abs(left(s) + c * dx - x - off) - hw - radius - SKIER_R;
              if (isTreat) { if (clear < -0.2) cost[r][c] -= 0.8; }
              else if (clear < 0.1) cost[r][c] += 50; else if (clear < 0.7) cost[r][c] += 4 * (0.7 - clear);
            }
          }
        }
      }
      // Everybody can see where a cliff wants to be taken, and that it is narrow.
      const cliff = nextCliff(sim.s);
      if (cliff.start < s0 + ROWS * DS) {
        for (let r = 0; r < ROWS; r++) {
          const s = s0 + r * DS;
          if (s < cliff.start || s > cliff.end) continue;
          for (let c = 0; c < COLS; c++) {
            const wide = Math.abs(left(s) + c * dx - lineAt(cliff, s)) - cliff.half * 0.5;
            if (wide > 0) cost[r][c] += Math.min(6, wide * 1.6);
          }
        }
      }
      const span = Math.max(1, Math.floor((DS * REACH * 0.62) / dx));
      for (let r = ROWS - 2; r >= 0; r--) {
        // Going along with the piste is free; only crossing it takes effort.
        for (let c = 0; c < COLS; c++) {
          let best = Infinity;
          for (let k = -span; k <= span; k++) {
            const n = c + k;
            if (n >= 0 && n < COLS) best = Math.min(best, cost[r + 1][n] + Math.abs(k) * 0.12);
          }
          cost[r][c] += best === Infinity ? 50 : best;
        }
      }
      let best = Infinity;
      for (let c = 0; c < COLS; c++) {
        const x = left(s0 + 3) + c * dx;
        const far = Math.abs(x - x0);
        const value = cost[2][c] + far * 0.15 + (far > 3 ? (far - 3) * 30 : 0);
        if (value < best) { best = value; aim = x; aimS = s0 + 3; }
      }
      if (seen.size > 400) seen = new Map();
    }
    // They lean along with the piste, and on top of that go for the gap they chose.
    const lead = sim.speed * 0.14, lane = Math.atan(centerSlope(sim.s + lead + sim.speed * delay * 0.35));
    const across = aim - centerX(aimS) - (sim.x - centerX(sim.s)) - lead * Math.sin(sim.heading - lane);
    queue.push(Math.max(-1, Math.min(1, (lane + Math.atan2(across, 3)) / 0.86)));
    return queue.length > lag ? queue.shift()! : 0;
  };
};

// --- Tricks: the same players, tapping in different ways --------------------

/** Hops only where the snow ahead is clear and straight, not too often, never on the way to a cliff, and does not get greedy on ramps. */
const sensible = (make: MakeBot): MakeBot => (nodes, rand) => {
  const bot = make(nodes, rand);
  let since = 0, tapsInAir = 0;
  return (sim, live) => {
    const steer = bot(sim, live);
    since += STEP;
    if (sim.grounded) {
      tapsInAir = 0;
      if (since > 3 && Math.abs(sim.heading) < 0.3) {
        const slope = Math.tan(sim.heading), reach = sim.speed * 1.15;
        const cliff = nextCliff(sim.s);
        let clear = (sim.s > cliff.s || sim.s + reach < cliff.s) && Math.abs(centerSlope(sim.s + reach) - centerSlope(sim.s)) < 0.25;
        for (const e of live) {
          const ds = e.s - sim.s;
          if (e.kind === Kind.Gem || e.kind === Kind.Ice || e.kind === Kind.Snowman || e.passed || ds < 0 || ds > reach) continue;
          if (Math.abs(sim.x + slope * ds - e.x) - e.hw - e.r < 1.7) { clear = false; break; }
        }
        if (clear) { sim.tap(steer); since = 0; }
      }
    } else if (sim.big && sim.trick < 0 && tapsInAir < 2 && sim.airLeft > 0.5) {
      sim.tap(steer);
      tapsInAir++;
    }
    return steer;
  };
};

/** Hammers the screen four times a second, whatever is ahead. */
const spam = (make: MakeBot): MakeBot => (nodes, rand) => {
  const bot = make(nodes, rand);
  let since = 0;
  return (sim, live) => {
    const steer = bot(sim, live);
    since += STEP;
    if (since > 0.25) { since = 0; sim.tap(steer); }
    return steer;
  };
};

const most = { ratio: 0, peak: 0 };
const pct = (v: number[], p: number) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * p))];
const NAMES = ['pino', 'tronco', 'cerca', 'riel', 'bola', 'pisanieves'];

function report(name: string, results: Result[]) {
  const d = results.map((r) => r.dist), t = results.map((r) => r.time);
  const hits: Record<string, number> = {};
  for (const r of results) if (r.into >= 0) hits[NAMES[r.into]] = (hits[NAMES[r.into]] ?? 0) + 1;
  console.log(
    `${name.padEnd(22)} time p10/p50/p90 ${[0.1, 0.5, 0.9].map((p) => pct(t, p).toFixed(0) + 's').join(' / ').padEnd(20)}` +
    ` dist p50 ${pct(d, 0.5).toFixed(0).padStart(5)} m  score p50 ${pct(results.map((r) => r.score), 0.5).toString().padStart(6)}` +
    `  combo p50 ${pct(results.map((r) => r.combo), 0.5)}  crashed ${results.filter((r) => r.into >= 0).length}/${results.length}  ${JSON.stringify(hits)}`,
  );
}

// 1. Geometry: no obstacle may touch the safe line, on any seed, with openings of either width.
if (PART === 'line') {
  let tightest = Infinity, checked = 0;
  for (const isWide of [false, true]) for (let seed = 1; seed <= SEEDS; seed++) {
    const nodes: number[][] = [], obstacles: number[][] = [];
    const sim = new Sim({
      spawn: (e) => { if (e.kind < Kind.Snowman && !e.pace) obstacles.push(...solids(e)); },
      despawn() {}, event() {},
    });
    sim.isWide = isWide;
    sim.tracePath((s, x) => nodes.push([s, x]));
    sim.reset(seed);
    while (sim.s < 3000) { sim.s += 20; sim.ps = sim.s; sim.x = 1e4; sim.step(0); }
    let i = 0;
    for (const [x, s, r, hw] of obstacles.sort((a, b) => a[1] - b[1])) {
      checked++;
      while (i < nodes.length - 2 && nodes[i + 1][0] < s - 6) i++;
      for (let k = i; k < Math.min(nodes.length - 1, i + 6); k++) {
        const [s0, x0] = nodes[k], [s1, x1] = nodes[k + 1];
        for (let j = 0; j <= 20; j++) {
          const ps = s0 + ((s1 - s0) * j) / 20;
          const px = centerX(ps) + mix(x0 - centerX(s0), x1 - centerX(s1), j / 20);
          const gap = Math.hypot(Math.max(0, Math.abs(px - x) - hw), ps - s) - r - SKIER_R;
          if (gap < tightest) tightest = gap;
        }
      }
    }
  }
  console.log(`Safe line: ${checked} obstacles on ${SEEDS} seeds x 3 km, tightest free margin ${tightest.toFixed(2)} m`);
  expect(tightest > 0, 'something stands on the safe line');
}

// 2. Same seed, same course: whatever the speed, the steering or the tricks.
function layout(seed: number, makeBot: MakeBot, hurry: boolean) {
  const seen: string[] = [], nodes: number[][] = [];
  const sim = new Sim({
    // For moving things, the path they follow is what has to match.
    spawn: (e) => seen.push([e.kind, e.pace ? [e.meet, e.off, e.drift, e.pace, e.lead] : [e.x, e.s, e.alt], e.scale, e.rot].flat().join()),
    despawn() {}, event() {},
  });
  sim.tracePath((s, x) => nodes.push([s, x]));
  sim.reset(seed);
  const bot = makeBot(nodes, mulberry(seed));
  while (sim.s < 4000 && !sim.crashed) {
    if (hurry) { sim.flow = 2.5; sim.burst = 3.5; }
    sim.step(bot(sim, new Set()));
  }
  return seen;
}
if (PART === 'same') {
  let unequal = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const base = layout(seed, follower, false);
    for (const other of [layout(seed, follower, true), layout(seed, sensible(follower), false), layout(seed, spam(person(0.28, 0.45, 0.12)), false)]) {
      const n = Math.min(base.length, other.length);
      if (n < 5 || base.slice(0, n).join('|') !== other.slice(0, n).join('|')) unequal++;
    }
  }
  console.log(`Same seed at other speeds and with tricks: ${unequal ? `${unequal} courses differ` : 'identical courses'}`);
  expect(!unequal, 'the same seed gives different courses');
}

// The easy trees for whoever is new: a skier who only follows the way gets past all of them, and
// so does one who jumps the log when told to. What comes after is a piste like any other.
if (PART === 'practice') {
  let fell = 0, jumped = 0, tightest = Infinity, slowest = 0, quickest = Infinity;
  for (let seed = 1; seed <= SEEDS; seed++) for (const jumps of [false, true]) {
    const live = new Set<Ent>(), nodes: number[][] = [];
    const sim = new Sim({ spawn: (e) => live.add(e), despawn: (e) => live.delete(e), event: (name, e) => { if (name === 'over' && e!.kind === Kind.Log) jumped++; } });
    sim.tracePath((s, x) => nodes.push([s, x]));
    sim.isPractice = true;
    sim.reset(seed);
    const guided = follower(nodes);
    while (sim.isPractising && !sim.crashed) {
      const isAtLogs = jumps && sim.s > PRACTICE.jump;
      if (isAtLogs && sim.s > 88 && sim.s < 88.2) sim.tap(0);
      sim.step(isAtLogs ? Math.max(-1, Math.min(1, (sim.practiceSide * 0.8 - sim.x + centerX(sim.s)) * 0.3)) : guided(sim, live));
      for (const e of live) if (e.kind === Kind.Pine) tightest = Math.min(tightest, Math.hypot(e.x - sim.x, e.s - sim.s) - e.r - SKIER_R);
    }
    if (sim.crashed) fell++;
    slowest = Math.max(slowest, sim.time);
    quickest = Math.min(quickest, sim.time);
  }
  console.log(`Practice: ${SEEDS * 2} runs, ${fell} falls, ${jumped}/${SEEDS} logs jumped, ${tightest.toFixed(1)} m to the nearest tree, ${quickest.toFixed(1)}-${slowest.toFixed(1)} s`);
  expect(!fell, 'somebody who follows the way falls while practising');
  expect(jumped === SEEDS, 'the log cannot be jumped when told to');
  expect(tightest > 1, 'the trees to learn on are too close');
}

// 3. Physics and difficulty.
const run = (name: string, bot: MakeBot, max?: number) => {
  const results = Array.from({ length: SEEDS }, (_, i) => play(i + 1, bot, max));
  report(name, results);
  for (const r of results) {
    if (r.dist > 200) most.ratio = Math.max(most.ratio, r.score / r.dist);
    most.peak = Math.max(most.peak, r.peak);
  }
  return results;
};
if (PART === 'crowd') {
  run('does nothing', idle);
  run('hugs the edge', () => () => 1); // must not be a safe strategy
  run('beginner (0.42 s lag)', person(0.42, 0.8, 0.35));
}
for (const [name, bot] of [['regular', person(0.28, 0.45, 0.12)], ['expert', person(0.18, 0.2, 0.02)]] as [string, MakeBot][]) {
  for (const [how, make, part] of [['no tricks', bot, ''], ['sensible', sensible(bot), '-hops'], ['spams', spam(bot), '-spam']] as [string, MakeBot, string][]) {
    if (PART !== name + part) continue;
    const r = run(`${name}, ${how}`, make);
    const mean = (f: (x: Result) => number) => r.reduce((a, x) => a + f(x), 0) / r.length;
    console.log(`${''.padEnd(22)} mean score ${mean((x) => x.score).toFixed(0)}  points per metre ${(mean((x) => x.score) / mean((x) => x.dist)).toFixed(2)}` +
      `  snowmen/run ${mean((x) => x.smashed).toFixed(1)}  tricks/run ${mean((x) => x.tricks).toFixed(1)}  cliffs/run ${mean((x) => x.cliffs).toFixed(1)}, ${((100 * mean((x) => x.zones)) / Math.max(0.01, mean((x) => x.cliffs))).toFixed(0)}% landed in the zone  wobbles/run ${mean((x) => x.wobbles).toFixed(1)}`);
  }
}
// The worst case for the generator is every metre at the most speed tricks can give.
const flatOut: MakeBot = (nodes) => {
  const bot = follower(nodes);
  return (sim, live) => {
    if (sim.s > 600) { sim.flow = 2.5; sim.burst = 3.5; }
    return bot(sim, live);
  };
};
const onLine: Partial<Record<typeof PART, [string, MakeBot]>> = {
  safe: ['follows safe line', follower], fast: ['safe line, flat out', flatOut], tricks: ['safe line + sensible', sensible(follower)],
};
if (onLine[PART]) {
  const all = run(...onLine[PART]!);
  const jumps = all.reduce((n, r) => n + r.cliffs, 0), missed = jumps - all.reduce((n, r) => n + r.zones, 0);
  console.log('Most live objects at once:', Math.max(...all.map((r) => r.maxLive)));
  console.log(`Cliffs taken on the safe line: ${jumps}, missed zones: ${missed}`);
  expect(!all.some((r) => r.into >= 0), 'crashed on the safe line');
  expect(jumps > 0 && !missed, 'missed the landing of a cliff');
}

/**
 * Follows the safe line, but goes for every rail and fence that can be slid along, stays on
 * to the end and comes back. Getting on and off has to be safe wherever they are.
 */
if (PART === 'rails') {
  let seen = 0, taken = 0, metres = 0, longest = 0, crashes = 0, points = 0, distance = 0;
  let aside = 0, left = 0, withGems = 0, bent = 0;
  const where: string[] = [], byKind = { [Kind.Rail]: [0, 0], [Kind.Fence]: [0, 0] } as Record<number, number[]>;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const live = new Set<Ent>(), nodes: number[][] = [], runs = new Map<number, Ent>(), ridden = new Set<number>(), paid = new Set<number>(), turns = new Map<number, number[]>();
    const sim: Sim = new Sim({
      spawn(e) {
        live.add(e);
        if (e.ride) {
          if (!runs.has(e.group)) runs.set(e.group, { ...e });
          turns.set(e.group, [...(turns.get(e.group) ?? []), e.x - centerX(e.s)]);
        }
        if (e.kind === Kind.Gem) for (const o of live) if (o.ride && Math.abs(o.s - e.s) <= o.hw + 0.1 && Math.abs(o.x - e.x) < 1) paid.add(o.group);
      },
      despawn: (e) => live.delete(e),
      event(name, e, value) {
        if (name === 'grind') ridden.add(e!.group);
        if (name === 'grindEnd') { metres += sim.slid; longest = Math.max(longest, sim.slid); points += value; }
      },
    });
    sim.tracePath((s, x) => nodes.push([s, x]));
    sim.reset(seed);
    const safe = follower(nodes);
    let last = '';
    while (sim.s < 3000 && !sim.crashed) {
      let steer = safe(sim, live);
      for (const e of runs.values()) {
        const startX = e.x - Math.cos(e.turn) * e.hw, startS = e.s - Math.sin(e.turn) * e.hw, ds = startS - sim.s;
        if (ds > sim.speed * 0.85 || ds < -1 || ridden.has(e.group)) continue;
        // In line with it by the time it starts. A fence also needs a hop, to come down on it.
        const lead = Math.max(3, Math.min(ds + 1.5, sim.speed * 0.4)), at = sim.s + sim.speed * 0.12;
        const line = (s: number) => startX + (s - startS) * (s > startS ? 1 / Math.tan(e.turn) : centerSlope(startS - 2));
        steer = Math.max(-1, Math.min(1, Math.atan2(line(at + lead) - sim.x - sim.speed * 0.12 * Math.tan(sim.heading), lead) / 0.86));
        if (e.kind === Kind.Fence && ds < sim.speed * 0.42 && sim.grounded) sim.tap(steer);
        last = `${NAMES[e.kind]} at ${startS.toFixed(0)}`;
      }
      sim.step(steer);
    }
    if (sim.crashed) { crashes++; where.push(`seed ${seed}: ${NAMES[sim.crashedInto!.kind]} at ${sim.s.toFixed(0)}, after ${last}`); }
    for (const [group, e] of runs) if (e.s < sim.s - 5) {
      seen++; byKind[e.kind][0]++;
      if (ridden.has(group)) { taken++; byKind[e.kind][1]++; }
      const at = turns.get(group)!, middle = at.reduce((sum, x) => sum + x, 0) / at.length;
      if (Math.abs(middle) > 1.8) aside++;
      if (middle < 0) left++;
      if (paid.has(group)) withGems++;
      if (Math.max(...at) - Math.min(...at) > 0.8) bent++;
    }
    distance += sim.s;
  }
  console.log(`Rails and fences to slide along: ${seen} in ${(distance / 1000).toFixed(0)} km, one every ${(distance / seen).toFixed(0)} m. Taken: rails ${byKind[Kind.Rail][1]}/${byKind[Kind.Rail][0]}, fences ${byKind[Kind.Fence][1]}/${byKind[Kind.Fence][0]}`);
  console.log(`${(metres / taken).toFixed(1)} m each, ${longest.toFixed(1)} m the longest, ${(points / distance).toFixed(2)} points per metre of piste, ${crashes} crashes${where.length ? `\n  ${where.slice(0, 12).join('\n  ')}` : ''}`);
  const share = (n: number) => `${((n / seen) * 100).toFixed(0)}%`;
  console.log(`To one side ${share(aside)}, on the left ${share(left)}, not straight ${share(bent)}, with gems ${share(withGems)}`);
  expect(aside > seen * 0.6, 'too many down the middle');
  expect(left > seen * 0.35 && left < seen * 0.65, 'most of them on the same side');
  expect(withGems > seen * 0.12 && withGems < seen * 0.28, 'gems on more or fewer than one in five');
  expect(taken > seen * 0.8, 'too few could be taken');
  expect(crashes === 0, 'crashed getting on or off');
}
if (most.peak) console.log(`Top speed reached: ${most.peak.toFixed(1)} m/s, most points per metre in a run of 200 m or more: ${most.ratio.toFixed(1)}`);
if (PART === 'safe') console.log('Speed at 0/300/1000/2000/3000/6000 m:', [0, 300, 1000, 2000, 3000, 6000].map((s) => cruiseSpeed(s).toFixed(1)).join(' / '), 'm/s');

// 4. Races: one course for everybody, whoever falls, and getting up is always safe.
const GOAL = 1000;
if (PART === 'races') {
  let fallen = 0, again = 0, apart = 0, late = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    // Falls every so often, wherever it is, or never.
    const race = (falls: boolean, resumeAt = 0) => {
      const made: string[] = [], rand = mulberry(seed * 77 + 5), nodes: number[][] = [];
      let at = resumeAt + 60 + rand() * 120;
      const live = new Set<Ent>();
      const sim: Sim = new Sim({
        spawn: (e) => {
          live.add(e);
          made.push([e.kind, (e.pace ? e.off : e.x).toFixed(4), (e.pace ? e.meet : e.s).toFixed(4), e.scale.toFixed(4)].join());
          if ((e.pace ? e.meet : e.s) > GOAL - 8) late++;
        },
        despawn: (e) => live.delete(e),
        event: () => {},
      });
      sim.goal = GOAL;
      sim.tracePath((s, x) => nodes.push([s, x]));
      sim.reset(seed);
      if (resumeAt) sim.skipTo(resumeAt);
      const bot = follower(nodes);
      while (sim.s < GOAL && sim.time < 300) {
        if (falls && sim.s > at) {
          fallen++;
          at = sim.s + 60 + rand() * 120;
          sim.recover(Math.min(sim.s + rand() * 8, GOAL - 2));
        }
        sim.step(bot(sim, live));
        if (sim.crashed) { again++; sim.recover(sim.s); }
      }
      return made;
    };
    const clean = race(false), rough = race(true), back = race(true, 430);
    if (clean.join('|') !== rough.join('|') || clean.join('|') !== back.join('|')) apart++;
  }
  console.log(`Races: ${fallen} falls, ${again} crashes after getting up, ${apart} courses differ, ${late} things past the finish`);
  expect(fallen > 0 && !again && !apart && !late, 'races are not the same or not safe for everybody');
}

// On a shared screen nobody rides the piste that is drawn. It has to be everybody's piste,
// without anything that moves, and a skier whose phone is gone has to get down by itself.
if (PART === 'screen') {
  let unlike = 0, movers = 0, lost = 0, crowded = 0, slowest = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const drawn: string[] = [], ridden: string[] = [];
    const note = (list: string[]) => (e: Ent) => { list.push([e.serial, e.kind, e.x, e.s, e.scale].join()); };
    const scout = new Sim({ spawn(e) { note(drawn)(e); if (e.pace) movers++; }, despawn() {}, event() {} });
    scout.goal = GOAL;
    scout.isWide = true;
    scout.reset(seed);
    for (let s = 0; s <= GOAL; s += 0.4) { scout.scout(s, Math.max(0, s - 38)); crowded = Math.max(crowded, scout.liveCount); }
    const sim = new Sim({ spawn: note(ridden), despawn() {}, event() {} });
    sim.goal = GOAL;
    sim.isWide = true;
    sim.reset(seed, 1 + (seed % 8));
    while (sim.s < GOAL && sim.time < 300) {
      sim.step(sim.autopilot());
      if (sim.crashed) { lost++; sim.recover(sim.s); }
    }
    slowest = Math.max(slowest, sim.time);
    if (drawn.sort().join('|') !== ridden.sort().join('|')) unlike++;
  }
  console.log(`Shared screen: ${unlike} pistes differ, ${movers} moving things, ${lost} falls by autopilot, ${slowest.toFixed(0)} s the slowest, ${crowded} live objects at most`);
  expect(!unlike && !movers && !lost, 'the shared screen shows another piste, or it is not safe');
}

if (wrong.length) {
  console.error(`FAIL: ${wrong.join('; ')}`);
  process.exit(1);
}
