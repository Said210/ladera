// A race on one shared screen: up to eight skiers on the same piste, each steered from a
// phone. This runs everybody's race, frames the group with one camera and tells the phones
// what they should feel. Moving obstacles need no agreement between skiers: they first
// appear further down than a race goes.
import { LOOKS } from './models';
import { Kind, STEP, isLine, Sim, TRICKS, Trick, centerX, groundY, type Ent, type EventName } from './sim';
import type { Sound } from './audio';
import { SCALE, type Pose } from './skier';
import { ENOUGH, TOGETHER } from './lift';
import type { Actor, Frame, View } from './view';
import { ScreenLink } from './link';
import { drawEmote, isDark, parking, startX } from './friends';
import { News, ON_SKIS, ON_SNOWBOARD, keepScreenRace, type Player, type Race, type Row, type ScreenRace } from './party';

/** Whoever is this far behind the first one drops out of the picture. */
export const TAIL = 34;
/** And is brought back this far behind it. */
const REJOIN = 27;
const TUMBLE_TIME = 1.15, RISE_TIME = 0.6;
/** Share of speed won by the last one of the group. */
const HELP = 0.12;
const SILENCE = 1500; // ms without steering before the skier goes on by itself
const LAST_CALL = 15; // seconds for the rest, once somebody has arrived
const LONGEST = 215; // seconds, a bit less than what the server waits
const HIDE_DELAY = 0.025; // seconds of delay that nobody notices
const MOST_DELAY = 0.1; // and the most that is made up for

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));
const $ = (id: string) => document.getElementById(id)!;

type Doing = 'wait' | 'run' | 'crash' | 'rise' | 'done';

class Racer {
  readonly pose: Pose = { x: 0, s: 0, alt: 0, heading: 0, turnRate: 0, speed: 0, vy: 0, grounded: true, steer: 0, prep: 0, wobble: 0, trick: Trick.None, trickP: 0, trickDir: 1 };
  readonly sim: Sim;
  doing: Doing = 'wait';
  /** Seconds in that. */
  t = 0;
  steer = 0;
  taps = -1;
  heardAt = -1e9;
  delay = 0;
  time: number | null = null;
  isHere = true;
  isAway = false;
  place = 0;
  toldPlace = 0;
  toldAt = 0;
  fallX = 0;
  fallS = 0;
  /** Where its name is now. */
  tagX = 0;
  tagY = 0;
  row = -1;

  constructor(
    readonly id: number, public name: string, readonly actor: Actor,
    readonly tag: HTMLElement, readonly dot: HTMLElement, readonly line: HTMLElement,
    onEvent: (r: Racer, name: EventName, e: Ent | null, value: number) => void,
  ) {
    this.sim = new Sim({ spawn() {}, despawn() {}, event: (name, e, value) => onEvent(this, name, e, value) });
    this.sim.isWide = true;
  }

  /** What counts for the places. */
  isAheadOf(other: Racer) {
    if (this.time !== null || other.time !== null) return (this.time ?? Infinity) < (other.time ?? Infinity);
    return this.sim.s > other.sim.s;
  }

  go(doing: Doing) { this.doing = doing; this.t = 0; }
}

export interface TvHooks {
  /** Through the server, for phones that cannot be reached directly. */
  tell(id: number, n: number, v: number): void;
  signal(to: number, data: string): void;
  count(text: string, isGo: boolean): void;
  over(rows: Row[]): void;
  toast(text: string): void;
  /** 0 is everything. More: less of it, for a device that cannot keep up. */
  detail(level: number): void;
}

export class Tv {
  readonly link: ScreenLink;
  /** seconds since the start */
  clock = 0;
  isPaused = false;
  private racers = new Map<number, Racer>();
  private actors = new Map<number, Actor>();
  /** Those who said that they go down on a snowboard. */
  private boards = new Set<number>();
  private scout: Sim;
  private race: Race | null = null;
  private code = '';
  private phase: 'off' | 'room' | 'count' | 'race' | 'over' = 'off';
  private goAt = 0;
  /** They come on the chairlift during the count. */
  private isArriving = false;
  private leftAtPause = 0;
  private counted = 9;
  private acc = 0;
  private overAt = 0;
  private firstAt = 0;
  private savedAt = 0;
  private front = 0; private frontV = 0; private lastFront = 0; private rear = 0;
  private tagH = 30;
  private box = { left: 0, width: 1 };
  private cues = new Map<string, number>();
  private at = { x: 0, y: 0 };
  private pace = { frames: 0, slow: 0, time: 0, level: 0, first: 0, isOver: false };
  private frame: Frame = { points: [], at: 0, front: 0, speed: 0, left: 0, right: 0, top: 0, bottom: 0, poses: [] };
  private middle: Pose = { x: 0, s: 0, alt: 0, heading: 0, turnRate: 0, speed: 0, vy: 0, grounded: true, steer: 0, prep: 0, wobble: 0, trick: Trick.None, trickP: 0, trickDir: 1 };

  constructor(private view: View, private sound: Sound, private on: TvHooks) {
    this.scout = new Sim({ spawn: (e) => view.spawn(e), despawn: (e) => view.despawn(e), event() {} });
    this.scout.isWide = true;
    this.link = new ScreenLink((to, data) => on.signal(to, data), {
      steer: (id, steer, taps) => this.steer(id, steer, taps, true),
      delay: (id, ms) => { const r = this.racers.get(id); if (r) r.delay = ms / 1000; },
    });
  }

  get isOn() { return this.phase !== 'off'; }
  get isRacing() { return this.phase === 'count' || this.phase === 'race'; }
  get list() { return [...this.racers.values()]; }

  // --- Who is here -------------------------------------------------------------

  /** The waiting room: everybody lines up at the top as they come in. */
  open(code: string) {
    this.code = code;
    this.race = null;
    this.phase = 'room';
    this.isPaused = false;
    keepScreenRace(null);
    this.view.setBest(0);
    this.view.setGoal(0);
    this.scout.goal = 1000;
    this.scout.reset(1 + Math.floor(Math.random() * 1e6));
    this.view.reset();
    this.view.lift.isPutAway = true; // too close to the camera here
    this.view.setFrame(this.frame, true);
    for (const r of this.racers.values()) this.stand(r);
  }

  close() {
    this.phase = 'off';
    this.race = null;
    this.link.keep([]);
    for (const id of [...this.racers.keys()]) this.remove(id);
    keepScreenRace(null);
    this.scout.clear();
    this.view.setFrame(null);
    $('dots').replaceChildren();
  }

  /** Who is in the party now. During a race nobody leaves the piste for losing the line. */
  present(players: Player[]) {
    if (!this.isOn) return;
    for (const { id, name } of players) {
      let r = this.racers.get(id);
      if (r && r.name !== name && !this.isRacing) { this.remove(id); r = undefined; }
      if (!r) {
        if (this.isRacing) continue; // comes in for the next one
        r = this.add(id, name);
        this.stand(r);
        r.pose.x += 3;
        r.pose.s -= 5;
        r.pose.speed = 6;
      }
      if (this.isRacing && !r.isHere) r.toldAt = 0; // back: tell it how things are
      r.isHere = true;
    }
    for (const r of this.racers.values()) {
      if (players.some((p) => p.id === r.id)) continue;
      r.isHere = false;
      if (this.phase === 'room') this.remove(r.id);
    }
    if (!this.isRacing) this.link.keep(players.map((p) => p.id));
  }

  isIn(id: number) { return this.racers.has(id); }

  /** What a phone says to this screen alone. */
  hear(id: number, data: string) {
    if (data !== ON_SKIS && data !== ON_SNOWBOARD) { this.link.hear(id, data); return; }
    if (id < 0 || id >= LOOKS.length) return;
    data === ON_SNOWBOARD ? this.boards.add(id) : this.boards.delete(id);
    const r = this.racers.get(id);
    if (r) r.actor.skier.isOnBoard = this.boards.has(id);
  }

  private add(id: number, name: string) {
    let actor = this.actors.get(id);
    if (!actor) this.actors.set(id, (actor = this.view.addActor(id)));
    actor.skier.reset();
    actor.skier.isOnBoard = this.boards.has(id);
    actor.tracks.clear();
    actor.fade.value = 0;
    actor.group.visible = true;
    const make = (tag: string, parent: string) => {
      const el = document.createElement(tag);
      el.style.setProperty('--c', LOOKS[id].coat);
      el.style.setProperty('--t', LOOKS[id].trim);
      el.classList.toggle('dark', isDark(id));
      $(parent).append(el);
      return el;
    };
    const tag = make('div', 'tags'), line = make('li', 'rank');
    tag.append(Object.assign(document.createElement('b'), { textContent: name }));
    line.append(document.createElement('i'), Object.assign(document.createElement('b'), { textContent: name }), document.createElement('span'));
    const r = new Racer(id, name, actor, tag, make('i', 'dots'), line, (...args) => this.happens(...args));
    this.racers.set(id, r);
    return r;
  }

  private remove(id: number) {
    const r = this.racers.get(id);
    if (!r) return;
    this.racers.delete(id);
    r.actor.group.visible = false;
    for (const el of [r.tag, r.dot, r.line]) el.remove();
  }

  private stand(r: Racer) {
    r.go('wait');
    r.time = null;
    r.isAway = false;
    r.sim.lag = 0;
    r.actor.skier.reset();
    r.actor.tracks.clear();
    r.actor.skier.scale = SCALE;
    r.actor.fade.value = 0;
    const { x, s } = this.spot(r);
    Object.assign(r.pose, { x, s, alt: 0, heading: -0.7, speed: 0, turnRate: 0, vy: 0, wobble: 0, trick: Trick.None, grounded: true, prep: 0 });
  }

  /** Side by side as the camera sees them. */
  private spot(r: Racer) {
    const ids = [...this.racers.keys()].sort((a, b) => a - b), d = (ids.indexOf(r.id) - (ids.length - 1) / 2) * 1.75;
    const { x, z } = this.view.viewDir, k = Math.hypot(x, z) || 1;
    return { x: (d * z) / k, s: 8 - (d * x) / k };
  }

  // --- The race ----------------------------------------------------------------

  /** from: goes on with a race that was under way when the page was lost. */
  begin(race: Race, from: ScreenRace | null = null) {
    this.race = race;
    this.phase = 'count';
    this.isPaused = false;
    this.acc = this.clock = this.overAt = this.firstAt = 0;
    this.counted = 9;
    this.goAt = from ? Date.now() + 3300 : race.startsAt;
    this.view.setGoal(race.length);
    this.view.setBest(0);
    this.scout.goal = race.length;
    this.scout.reset(race.seed);
    this.isArriving = !from && !this.view.reducedMotion && this.goAt - Date.now() > ENOUGH * 1000;
    this.view.lift.begin(TOGETHER, this.isArriving ? race.racers.map(({ id }) => startX(race.racers, id)) : []);
    this.view.reset(); // no trees where they come down
    if (this.isArriving) this.sound.lift();
    this.view.setFrame(this.frame, this.isArriving);
    for (const id of [...this.racers.keys()]) if (!race.racers.some((p) => p.id === id)) this.remove(id);
    for (const { id, name } of race.racers) {
      const known = this.racers.get(id);
      const r = known && known.name === name ? known : (this.remove(id), this.add(id, name));
      const before = { x: r.pose.x, s: r.pose.s };
      this.stand(r);
      Object.assign(r.pose, before);
      r.sim.goal = race.length;
      r.sim.reset(race.seed, id + 1);
      r.sim.x = r.sim.px = startX(race.racers, id);
      r.toldAt = r.toldPlace = 0;
      r.heardAt = performance.now() + 4500; // time to answer
    }
    if (from) {
      this.clock = from.clock;
      for (const [id, s, time] of from.rows) {
        const r = this.racers.get(id);
        if (!r) continue;
        if (time !== null) { r.time = time; r.go('done'); this.firstAt ||= time / 1000; }
        if (s > 1) r.sim.skipTo(Math.min(s, race.length + 1));
        if (time !== null) r.sim.brake(race.length + parking(id).s);
        r.pose.x = r.sim.x;
        r.pose.s = r.sim.s;
      }
      for (const r of this.racers.values()) this.tell(r, News.Count, 3);
    }
    this.front = this.lastFront = Math.max(0, ...this.list.map((r) => r.sim.s));
    this.rear = Math.min(this.front, ...this.list.map((r) => r.sim.s));
    this.frontV = 0;
    this.scout.scout(this.front, Math.max(0, this.rear));
    this.view.setShot('run');
    $('rank').style.setProperty('--n', String(this.racers.size));
    this.resize();
    this.savedAt = 0;
    this.save(performance.now()); // the page can also be lost during the count
  }

  /** Over the server or straight from the phone. */
  steer(id: number, steer: number, taps: number, isDirect = false) {
    const r = this.racers.get(id), t = performance.now();
    if (!r) return;
    // What comes the long way was overtaken by what came straight, except for the taps.
    if (isDirect || !this.link.isDirect(id)) r.steer = steer;
    if (r.taps < 0 || Math.abs(taps - r.taps) > 8) r.taps = taps; // the phone lost its page, or this screen did
    else if (taps > r.taps) {
      r.taps = taps;
      if (r.doing === 'run' && !this.isPaused) r.sim.tap(steer);
    }
    if (this.phase !== 'count') r.heardAt = t;
    else r.heardAt = Math.max(r.heardAt, t);
  }

  pause(isPaused: boolean) {
    if (isPaused === this.isPaused || !this.isRacing) return;
    this.isPaused = isPaused;
    if (this.phase === 'count') {
      if (isPaused) this.leftAtPause = this.goAt - Date.now();
      // Whoever was still on a chair gets the time that was left.
      else this.goAt = Math.max(this.goAt, Date.now() + Math.max(1200, this.isArriving ? this.leftAtPause : 0));
    }
    for (const r of this.racers.values()) {
      this.tell(r, News.Pause, isPaused ? 1 : 0);
      r.heardAt = Math.max(r.heardAt, performance.now());
    }
  }

  private tell(r: Racer, n: number, v = 0) {
    if (!this.link.tell(r.id, n, v)) this.on.tell(r.id, n, v);
  }

  /** The same sound for eight people at once is noise. */
  private cue(name: string, gap: number, play: () => void) {
    const t = performance.now();
    if (t - (this.cues.get(name) ?? -1e9) < gap) return;
    this.cues.set(name, t);
    play();
  }

  private happens(r: Racer, name: EventName, e: Ent | null, value: number) {
    const { view, sound } = this, { sim } = r, y = r.actor.skier.group.position.y;
    switch (name) {
      case 'near':
      case 'over': {
        const seen = this.find(e!);
        if (seen) view.graze(seen, 1);
        this.cue('near', 350, () => sound.near(2));
        break;
      }
      case 'gem': {
        const seen = this.find(e!);
        if (!seen) break; // somebody else was faster
        view.despawn(seen);
        seen.alive = false;
        view.sparkle(seen);
        this.cue('gem', 90, () => sound.gem(sim.gemRun));
        break;
      }
      case 'smash': {
        const seen = this.find(e!);
        if (!seen) break; // whoever gets there first breaks it for everybody
        view.despawn(seen);
        seen.alive = false;
        view.smash(seen, sim.speed, sim.heading);
        this.cue('smash', 90, () => sound.burst());
        this.shout(r, '¡Adiós, muñeco!');
        this.tell(r, News.Land, 0.35);
        break;
      }
      case 'launch':
        this.cue('launch', 250, () => sound.launch());
        break;
      case 'grind':
        r.actor.skier.land(false);
        this.cue('clank', 120, () => sound.clank(e!.kind === Kind.Rail));
        this.tell(r, News.Land, 0.35);
        break;
      case 'grindEnd':
        if (sim.slid > 6) this.shout(r, `¡${Math.round(sim.slid)} m sobre ${e!.kind === Kind.Rail ? 'el riel' : 'la cerca'}!`);
        break;
      case 'hop':
        view.burst(sim.x, y, sim.s, 7, 2.4, sim.speed * 0.5);
        this.cue('hop', 90, () => sound.hop());
        break;
      case 'trick':
        this.cue('trick', 110, () => sound.trick(value === Trick.Tornado ? 2 : value === Trick.Grab || value === Trick.Eagle ? 0 : 1, value === Trick.Back || value === Trick.Front, sim.trickLen));
        break;
      case 'wobble':
        r.actor.skier.land();
        view.burst(sim.x, y, sim.s, 14, 3.2, sim.speed * 0.4);
        this.cue('wobble', 200, () => sound.wobble());
        this.tell(r, News.Land, 1);
        break;
      case 'land': {
        const { landed, big } = sim;
        r.actor.skier.land(big);
        view.burst(sim.x, y, sim.s, big ? 14 : 7, big ? 3.6 : 2.4, sim.speed * 0.4);
        if (landed.length && big) view.cheer(1);
        if (landed.length) this.cue('stomp', 120, () => sound.stomp(big ? landed.length + 1 : 0));
        else this.cue('land', 150, () => sound.land());
        if (big && landed.length && sim.landing !== 'deep') this.shout(r, landed.map((id) => TRICKS[id].name).join(' + '));
        this.tell(r, News.Land, big ? 0.8 : 0.35);
        break;
      }
      case 'crash':
        this.fall(r, e!);
        break;
    }
  }

  /** The one that is drawn, for one of a skier's own list. */
  private find(e: Ent) { return this.scout.ents.find((o) => o.alive && o.serial === e.serial) ?? null; }

  private fall(r: Racer, e: Ent) {
    const { sim, pose, actor } = r, { skier } = actor;
    const low = e.kind === Kind.Log || isLine(e.kind);
    Object.assign(pose, { x: sim.x, s: sim.s, alt: sim.alt, heading: sim.heading, speed: sim.speed });
    skier.crash(pose, low, Math.sign(sim.x - e.x) || 1);
    this.view.burst(sim.x, skier.group.position.y, sim.s, 34, 5);
    const seen = this.find(e);
    if (seen) this.view.graze(seen, 2.4);
    this.view.jolt(0.3);
    this.cue('crash', 160, () => this.sound.crash(true));
    r.go('crash');
    this.tell(r, News.Fell);
  }

  /** Up again, on the safe line. */
  private rise(r: Racer) {
    const { x, z } = r.actor.skier.group.position, { sim } = r;
    r.fallX = x;
    r.fallS = z;
    sim.recover(clamp(z, sim.s, Math.min(sim.s + 8, this.race!.length - 2)));
    r.actor.skier.reset();
    r.go('rise');
    this.tell(r, News.Up);
  }

  /** Too far behind to be seen: back at the rear of the group, a little slower than it goes. */
  private fetch(r: Racer) {
    const { sim } = r;
    sim.skipTo(this.top - REJOIN);
    sim.speed = Math.max(7, this.frontV * 0.72);
    r.actor.skier.reset();
    r.go('run');
    this.view.burst(sim.x, groundY(sim.x, sim.s), sim.s, 16, 3);
    this.cue('join', 300, () => this.sound.join());
    this.tell(r, News.Back);
  }

  /** How far the first one has got, the finish line at most. */
  private get top() {
    let top = 0;
    for (const r of this.racers.values()) top = Math.max(top, r.sim.s);
    return Math.min(top, this.race?.length ?? 0);
  }

  private step() {
    const race = this.race!, { top } = this;
    this.clock += STEP;
    for (const r of this.racers.values()) {
      const { sim } = r;
      r.t += STEP;
      if (r.doing === 'crash') {
        if (r.t <= TUMBLE_TIME) continue;
        // The others are far away by now: no use in getting up where nobody looks.
        if (sim.s < top - REJOIN) this.fetch(r); else this.rise(r);
      } else if (r.doing === 'rise') {
        if (r.t > RISE_TIME) r.go('run');
      } else if (r.doing === 'done') {
        sim.step(this.homeward(r));
      } else if (r.doing === 'run') {
        if (r.isAway) sim.shield = 0.2; // nobody is looking after it
        const behind = clamp((top - sim.s - 5) / (TAIL - 12), 0, 1);
        sim.help = r.isAway ? 0.86 : 1 + HELP * behind;
        const wish = r.isAway || r.delay < HIDE_DELAY ? 0 : Math.min(MOST_DELAY, r.delay);
        sim.lag = clamp(wish, sim.lag - STEP * 0.1, sim.lag + STEP * 0.1);
        if (!wish && sim.lag < 0.004) sim.lag = 0;
        sim.step(r.isAway ? sim.autopilot() : r.steer);
        if (sim.s >= race.length) this.arrive(r);
        else if (sim.s < top - TAIL) this.fetch(r);
      }
    }
  }

  private arrive(r: Racer) {
    r.time = Math.max(1, Math.round(this.clock * 1000));
    this.firstAt ||= this.clock;
    r.sim.brake(this.race!.length + parking(r.id).s);
    r.sim.lag = 0;
    r.sim.help = 1;
    r.go('done');
    this.view.cheer(1);
    this.rank();
    if (r.place === 1) this.sound.record();
    else this.cue('arrive', 200, () => this.sound.join());
    this.shout(r, r.place === 1 ? '¡Primer lugar!' : `${r.place}.º lugar`, 2400);
    this.tell(r, News.Place, r.place);
    this.tell(r, News.Finish, r.time);
    r.toldPlace = r.place;
  }

  /** Steers to a place of its own beside the others, and stops across the slope. */
  private homeward(r: Racer) {
    const { off, s } = parking(r.id), goal = this.race!.length + s, { sim } = r;
    if (sim.speed < 5) return off > 0 ? -1 : 1;
    return clamp(Math.atan(((centerX(goal) + off - sim.x) / Math.max(6, goal - sim.s)) * 1.5) / 0.86, -1, 1);
  }

  private rank() {
    const order = this.list.sort((a, b) => (a.isAheadOf(b) ? -1 : b.isAheadOf(a) ? 1 : a.id - b.id));
    order.forEach((r, i) => { r.place = i + 1; });
    return order;
  }

  private finish() {
    this.phase = 'over';
    keepScreenRace(null);
    this.on.over(this.rank().map((r): Row => [r.id, r.time, Math.floor(clamp(r.sim.s, 0, this.race!.length))]));
  }

  // --- Frame -------------------------------------------------------------------

  tick(real: number) {
    const now = performance.now(), dt = this.isPaused ? 0 : real;
    if (this.phase === 'off') return;
    this.watchPace(real);
    if (this.phase === 'count' && !this.isPaused) this.countDown();
    if (this.phase === 'race' || this.phase === 'over') {
      for (const r of this.racers.values()) {
        const wasAway = r.isAway;
        r.isAway = now - r.heardAt > SILENCE && r.doing !== 'done';
        if (wasAway && !r.isAway) r.sim.shield = Math.max(r.sim.shield, 1);
        if (wasAway !== r.isAway) r.tag.classList.toggle('away', r.isAway);
      }
      this.acc += dt;
      while (this.acc >= STEP) { this.step(); this.acc -= STEP; }
      if (this.phase === 'race') {
        const isAll = this.list.every((r) => r.time !== null);
        const isLate = (this.firstAt > 0 && this.clock > this.firstAt + LAST_CALL) || Date.now() - this.race!.startsAt > LONGEST * 1000;
        if (isAll || isLate) this.overAt ||= now;
        if (this.overAt && (isLate || now - this.overAt > 1300)) this.finish();
        this.save(now);
      }
    }
    if (this.phase === 'room') this.gather(real);
    this.pose(dt, now);
    this.aim(real);
    const { frame, middle } = this;
    middle.x = centerX(frame.at);
    middle.s = frame.at;
    middle.speed = frame.speed;
    this.view.render(dt, real, middle, false, frame.front);
    this.label(now);
    let speed = 0, carve = 0, isDown = false;
    for (const { doing, sim } of this.racers.values()) {
      if (doing !== 'run') continue;
      speed = Math.max(speed, sim.speed);
      isDown ||= sim.grounded;
      carve = Math.max(carve, Math.abs(sim.turnRate) * 0.14 + Math.abs(sim.heading) * 0.4);
    }
    const isMoving = speed > 0 && !this.isPaused;
    this.sound.ride(isMoving ? Math.min(1, speed / 23) : 0.15, isMoving ? Math.min(1, carve) : 0, isDown || !isMoving, !isMoving);
  }

  private countDown() {
    const left = (this.goAt - Date.now()) / 1000, count = Math.ceil(left);
    if (count < this.counted) {
      this.counted = count;
      if (left > -1 && count <= 3) this.on.count(count <= 0 ? '¡Ya!' : String(count), count <= 0);
    }
    const { lift } = this.view;
    lift.t = lift.touch - left;
    if (left > 0) return;
    this.phase = 'race';
    this.isArriving = lift.isHeld = false;
    this.acc = Math.min(0.1, -left);
    for (const r of this.racers.values()) {
      if (r.doing !== 'wait') continue;
      r.go('run');
      if (r.pose.grounded) continue;
      // Those of the first chair touch the snow at this very moment.
      r.actor.skier.land();
      this.view.burst(r.sim.x, groundY(r.sim.x, 0), 0, 16, 3);
      this.cue('land', 150, () => this.sound.land());
    }
  }

  /** Moving over to one's place in the waiting room, or to the start. */
  private gather(real: number) {
    for (const r of this.racers.values()) {
      const { x, s } = this.spot(r), { pose } = r;
      const left = Math.hypot(x - pose.x, s - pose.s);
      pose.x = damp(pose.x, x, 3.2, real);
      pose.s = damp(pose.s, s, 3.2, real);
      pose.speed = left * 2;
      pose.heading = damp(pose.heading, left > 0.6 ? 0.2 : -0.7, 4, real);
    }
  }

  private pose(dt: number, now: number) {
    const { view } = this, k = this.acc / STEP;
    const size = SCALE * (1 + 0.42 * clamp((view.frameHeight - 24) / 24, 0, 1));
    for (const r of this.racers.values()) {
      const { sim, pose, actor } = r, { skier } = actor;
      const wasGrounded = pose.grounded;
      if (this.phase === 'count' && this.isArriving) {
        view.lift.carry(this.race!.racers.findIndex(({ id }) => id === r.id), pose);
        pose.steer = damp(pose.steer, r.steer, 14, dt);
        if (!wasGrounded && pose.grounded) {
          skier.land();
          view.burst(pose.x, groundY(pose.x, pose.s), pose.s, 12, 2.6);
          this.cue('land', 150, () => this.sound.land());
        }
      } else if (this.phase === 'count' && r.doing === 'wait') {
        pose.speed = Math.hypot(sim.x - pose.x, sim.s - pose.s) * 2;
        pose.x = damp(pose.x, sim.x, 4, dt);
        pose.s = damp(pose.s, sim.s, 4, dt);
        pose.heading = damp(pose.heading, 0, 5, dt);
        pose.steer = damp(pose.steer, r.steer, 14, dt); // shows who is who before it starts
      } else if (r.doing === 'run' || r.doing === 'done' || r.doing === 'rise') {
        pose.x = sim.px + (sim.x - sim.px) * k;
        pose.s = sim.ps + (sim.s - sim.ps) * k;
        pose.alt = sim.palt + (sim.alt - sim.palt) * k;
        pose.heading = sim.pheading + (sim.heading - sim.pheading) * k;
        pose.turnRate = sim.turnRate;
        pose.speed = sim.speed;
        pose.vy = sim.vy;
        pose.grounded = sim.grounded;
        pose.steer = r.steer;
        pose.prep = sim.prep;
        pose.sit = pose.face = pose.tip = 0;
        pose.wobble = sim.wobble;
        pose.trick = sim.trick;
        pose.trickP = sim.trick >= 0 ? Math.max(0, sim.trickT - STEP * (1 - k)) / sim.trickLen : 0;
        pose.trickDir = sim.trickDir;
        pose.grind = sim.riding !== null;
        if (r.doing === 'rise') {
          const t = Math.min(1, r.t / RISE_TIME), ease = t * t * (3 - 2 * t);
          pose.x = r.fallX + (sim.x - r.fallX) * ease;
          pose.s = r.fallS + (sim.s - r.fallS) * ease;
          pose.heading = sim.heading * ease;
          pose.speed = 3 + 4 * ease;
        }
      }
      const isBlinking = r.doing === 'rise' || (r.doing === 'run' && sim.shield > 0 && !r.isAway);
      actor.fade.value = r.isAway ? 0.45 : isBlinking && Math.sin(now * 0.03) > 0 ? 0.6 : 0;
      skier.scale = size;
      skier.update(dt, pose, this.phase === 'room' ? 0.55 : 0, view.viewDir);
      if (dt === 0 || r.doing === 'crash' || this.phase === 'room' || this.phase === 'count') continue;
      actor.tracks.update(pose, sim.inPowder, skier.isOnBoard);
      const { y } = skier.group.position;
      if (pose.grind && sim.riding) { view.scrape(pose, y, sim.riding.kind === Kind.Rail, dt); continue; }
      if (!wasGrounded && pose.grounded && r.doing === 'done') skier.land(false);
      if (pose.grounded && Math.random() < dt * (8 + Math.abs(pose.turnRate) * 18) * Math.min(1, pose.speed / 14)) {
        const side = -Math.sign(pose.heading) || 1;
        view.puff(pose.x + side * 0.25, y + 0.1, pose.s - 0.4, side * (0.5 + Math.random() * 2), 0.7 + Math.random() * 1.6, pose.speed * 0.35);
      }
    }
  }

  /** What the camera has to show: the piste from the last one to well ahead of the first one. */
  private aim(real: number) {
    const { frame } = this, list = this.list;
    frame.poses = list.filter((r) => r.doing !== 'crash').map((r) => r.pose);
    const points = (frame.points = [] as number[]);
    if (this.phase === 'room') {
      frame.at = 8;
      frame.front = frame.speed = 0;
      frame.left = document.body.dataset.party === 'tv' ? 0.5 : 0.06;
      Object.assign(frame, { right: 0.05, top: 0.24, bottom: 0.2 });
      const half = Math.max(3.4, list.length * 0.875);
      const { x, z } = this.view.viewDir, k = Math.hypot(x, z) || 1;
      for (const d of [-half, half]) points.push((d * z) / k, 0, 8 - (d * x) / k, (d * z) / k, 2.6, 8 - (d * x) / k);
      return;
    }
    if (this.phase === 'count' && this.isArriving && this.goAt - Date.now() > 900) {
      // Close to the chairs, and further away once everybody is down.
      frame.at = -1;
      frame.front = frame.speed = 0;
      Object.assign(frame, { left: 0.04, right: 0.04, top: 0.1, bottom: 0.08 });
      const half = Math.max(3.6, list.length * 0.73 + 1);
      const back = -5 - 1.4 * list.length;
      for (const x of [-half, half]) points.push(x, 0, -3, x, 0, 1.5, Math.sign(x) * 1.2, 5.6, back);
      return;
    }
    const goal = this.race!.length, { top } = this;
    let last = top;
    for (const r of list) if (r.doing !== 'done') last = Math.min(last, r.pose.s);
    last = Math.max(last, top - TAIL);
    // Keeps up with the first one without lagging, and without jerking when that one falls.
    this.frontV = damp(this.frontV, clamp((top - this.lastFront) / Math.max(real, 1e-3), 0, 40), 2.5, real);
    this.lastFront = top;
    this.front += this.frontV * (this.isPaused ? 0 : real) + (top - this.front) * (1 - Math.exp(-2.5 * real));
    this.rear += this.frontV * (this.isPaused ? 0 : real) * 0.8 + (last - this.rear) * (1 - Math.exp(-2.8 * real));
    this.rear = Math.min(this.rear, this.front);
    const isHome = top >= goal;
    const from = this.rear - (isHome ? 7 : 4.5), to = isHome ? goal + 27 : Math.min(this.front + 13 + this.frontV * 0.85, goal + 27);
    frame.at = (from + to) / 2;
    frame.front = this.front;
    frame.speed = this.frontV;
    Object.assign(frame, { left: 0.02, right: 0.02, top: 0.1 + 0.008 * list.length, bottom: 0.02 });
    for (let k = 0; k <= 8; k++) {
      const s = from + ((to - from) * k) / 8, cx = centerX(s), half = k === 0 || k === 8 ? 4.5 : 7;
      points.push(cx - half, 0, s, cx + half, 0, s);
    }
    this.scout.scout(Math.max(this.scout.s, top, to - 50), Math.max(0, last));
  }

  resize() {
    const line = $('dots').getBoundingClientRect();
    this.box = { left: line.left, width: line.width };
    this.tagH = Math.max(16, ...this.list.map((r) => r.tag.offsetHeight));
  }

  /** Names, places and the line, over the picture. */
  private label(now: number) {
    const w = window.innerWidth, h = window.innerHeight, { tagH, race } = this;
    const taken: { x: number; y: number; w: number }[] = [];
    const list = this.list.map((r) => {
      const g = r.actor.skier.group.position;
      this.view.toScreen(g.x, g.y + 2.2 * r.actor.skier.group.scale.x, g.z, this.at);
      return { r, x: this.at.x, y: this.at.y, w: r.tag.offsetWidth };
    }).sort((a, b) => b.y - a.y);
    for (const spot of list) {
      spot.x = clamp(spot.x, spot.w / 2 + 6, w - spot.w / 2 - 6);
      spot.y = clamp(spot.y, tagH * 1.4, h - 6);
      // Names pile up instead of covering each other.
      const from = spot.y;
      for (let guard = 0; guard < 24; guard++) {
        const under = taken.find((o) => Math.abs(o.x - spot.x) < (o.w + spot.w) / 2 + 2 && Math.abs(o.y - spot.y) < tagH + 2);
        if (!under) break;
        spot.y = under.y - tagH - 2.5;
        if (spot.y > tagH * 1.4) continue;
        // No room left above: another pile next to it.
        spot.y = from;
        spot.x = under.x + (under.w + spot.w) / 2 + 6;
      }
      taken.push(spot);
      spot.r.tag.style.transform = `translate(${spot.x.toFixed(1)}px, ${spot.y.toFixed(1)}px) translate(-50%, -100%)`;
    }
    if (!race || !this.isRacing) return;
    const order = this.rank();
    order.forEach((r, i) => {
      r.dot.style.transform = `translateX(${(clamp(r.sim.s / race.length, 0, 1) * this.box.width).toFixed(1)}px)`;
      r.dot.style.zIndex = String(order.length - i);
      if (r.row !== i) {
        r.row = i;
        r.line.style.transform = `translateY(${i * 100}%)`;
        r.line.firstElementChild!.textContent = String(i + 1);
      }
      if (this.phase !== 'race') return;
      if ((r.place !== r.toldPlace && now - r.toldAt > 300) || now - r.toldAt > 1500) {
        r.toldAt = now;
        r.toldPlace = r.place;
        this.tell(r, News.Place, r.place);
        if (r.time !== null) this.tell(r, News.Finish, r.time);
        else this.tell(r, News.Way, Math.floor(clamp(r.sim.s, 0, race.length)));
      }
    });
  }

  /** A few words over a skier. */
  private shout(r: Racer, text: string, ms = 1300) {
    r.tag.querySelector('em')?.remove();
    const el = document.createElement('em');
    el.textContent = text;
    r.tag.append(el);
    setTimeout(() => el.remove(), ms);
  }

  /** A taunt over whoever sent it. */
  say(id: number, emote: number) {
    const r = this.racers.get(id);
    if (!r) return;
    r.tag.querySelector('.bubble')?.remove();
    const el = document.createElement('div');
    el.className = 'bubble';
    el.append(drawEmote(emote));
    r.tag.append(el);
    setTimeout(() => el.remove(), 2600);
  }

  private save(now: number) {
    if (now - this.savedAt < 400 || !this.race) return;
    this.savedAt = now;
    keepScreenRace({
      code: this.code, race: this.race, clock: this.clock,
      rows: this.list.map((r) => [r.id, Math.round(clamp(r.sim.s, 0, this.race!.length) * 10) / 10, r.time]),
    });
  }

  /** Televisions are slow computers: gives up detail before smoothness. */
  private watchPace(real: number) {
    const p = this.pace;
    if (p.isOver) return;
    p.frames++;
    p.time += real;
    if (real > 0.0215) p.slow++;
    if (p.frames < 90) return;
    const mean = p.time / p.frames, isSlow = p.slow > 45;
    p.frames = p.slow = p.time = 0;
    if (!isSlow || p.level === 5) return;
    if (p.level === 3 && mean > p.first * 0.92) {
      // Nothing gained: a TV that only shows 30 pictures a second. Let them be good ones.
      p.isOver = true;
      this.on.detail(0);
      return;
    }
    p.first ||= mean;
    this.on.detail(++p.level);
  }
}
