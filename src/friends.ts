// The other skiers of a party: where they are between one message and the next, their
// names and taunts over the piste, and the line that shows how far everybody has got.
import { LOOKS } from './models';
import { Trick, centerX, groundY } from './sim';
import type { Pose } from './skier';
import type { Actor, View } from './view';
import type { Player, Position } from './party';

/** What a skier is up to, as sent to the others. Tricks to the right start at 1, to the left at 7. A Ride with progress 1 goes along a rail, and one with ON_BOARD more, or less, is on a snowboard. */
export const Doing = { Ride: 0, Trick: 1, Crash: 13, Up: 17, Done: 18, Wobble: 19, Air: 20 } as const;
export const ON_BOARD = 0.25;
const PACE = 0.1; // seconds between two messages of the same skier
const PATIENCE = 0.45; // seconds that a skier is carried on without news
const GONE = 1.5; // and until it disappears
const START_GAP = 1.45; // metres between two skiers at the start

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));
const svgNS = 'http://www.w3.org/2000/svg';

/** Everybody works out the same places at the start, side by side. */
export const startX = (racers: Player[], id: number) => {
  const order = racers.map((racer) => racer.id).sort((a, b) => a - b);
  return (order.indexOf(id) - (order.length - 1) / 2) * START_GAP;
};
/** And after the finish, in two rows. */
export const parking = (id: number) => ({ off: (id % 4) * 2.9 - 4.35, s: id < 4 ? 17 : 22 });

/** Dark or light text, whichever reads better on that colour. */
export const isDark = (id: number) => [1, 2, 3, 4, 6].includes(id);

export function drawEmote(emote: number) {
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('aria-hidden', 'true');
  svg.appendChild(document.createElementNS(svgNS, 'use')).setAttribute('href', `#emote-${emote}`);
  return svg;
}

interface Sample { t: number; p: Position }

class Friend {
  readonly pose: Pose = { x: 0, s: 0, alt: 0, heading: 0, turnRate: 0, speed: 0, vy: 0, grounded: true, steer: 0, prep: 0, wobble: 0, trick: Trick.None, trickP: 0, trickDir: 1 };
  readonly samples: Sample[] = [];
  actor: Actor | null = null;
  doing = 0;
  isHere = true; // still in the party
  isDone = false;
  /** Best guess of where it is right now, for the line and the places. */
  progress = 0;
  /** Arrived, and its phone says nothing more: it goes to its place by itself. */
  /** On a snowboard, as far as is known. */
  isOnBoard = false;
  private isParking = false;
  private wait = 0.18; // seconds behind the news
  private late = 0;
  private lastY = 0;

  /** Seconds that it is shown behind the real one, more or less. */
  get behind() { return this.wait + 0.1; }

  constructor(readonly id: number, readonly name: string, readonly tag: HTMLElement, readonly dot: HTMLElement, x: number) {
    this.pose.x = x;
  }

  /**
   * Messages carry no time and may arrive in bunches. How long passed between two of them
   * follows from the way covered and the speed, so they are laid out by that.
   */
  hear(p: Position, now: number) {
    if (p[5] === Doing.Ride) this.isOnBoard = p[6] === ON_BOARD || p[6] === 1 - ON_BOARD;
    const last = this.samples[this.samples.length - 1];
    // Before the start it only says what they come on: until then the lift has them.
    if (!last && !p[0] && !p[4]) return;
    let t = now;
    if (last) {
      const [s0, x0, , , v0] = last.p, [s1, x1, , , v1, doing] = p, v = (v0 + v1) / 2;
      const step = v > 5 && doing !== Doing.Up ? clamp(Math.hypot(s1 - s0, x1 - x0) / v, PACE * 0.6, 0.6) : PACE;
      const off = now - last.t - step;
      // Clocks drift apart slowly; a big gap means that it really stopped for a while.
      if (Math.abs(off) < 0.8) t = last.t + step + off * (off < 0 ? 0.12 : 0.04);
      this.late = Math.max(this.late * 0.99, now - t);
    }
    this.samples.push({ t, p });
    if (this.samples.length > 14) this.samples.shift();
  }

  /** Works out the pose for this moment. Returns the seconds without news. */
  follow(now: number, dt: number, goal: number) {
    const { samples: list, pose } = this;
    if (!list.length) return 0;
    const silence = now - list[list.length - 1].t - this.wait;
    this.isParking = this.isDone && silence > (this.isParking ? 0 : 0.2);
    if (this.isParking) {
      const { off, s } = parking(this.id), leftS = goal + s - pose.s, leftX = centerX(goal + s) + off - pose.x;
      const pull = 1 - Math.exp(-2.2 * dt);
      pose.s += leftS * pull;
      pose.x += leftX * pull;
      pose.alt = damp(pose.alt, 0, 9, dt);
      pose.speed = Math.max(0, leftS) * 2.2;
      pose.heading = damp(pose.heading, off > 0 ? -0.86 : 0.86, 2, dt);
      pose.grounded = true;
      pose.trick = Trick.None;
      pose.turnRate = pose.vy = pose.wobble = 0;
      return 0;
    }
    // Changed little by little: it is the same as running their time faster or slower.
    this.wait += clamp(clamp(0.12 + this.late * 1.05, 0.15, 0.7) - this.wait, -0.05 * dt, 0.14 * dt);
    const t = now - this.wait;
    while (list.length > 2 && list[1].t <= t) list.shift();
    const a = list[0], b = list[1] ?? a, last = list[list.length - 1];
    const [as, ax, ah, ahead, av, , ap] = a.p, [bs, bx, bh, bhead, bv, bd, bp] = b.p;
    const span = b.t - a.t, u = span > 0 ? clamp((t - a.t) / span, 0, 1) : 1;
    const wasS = pose.s, wasHeading = pose.heading;
    let s = bs, x = bx, y = groundY(bx, bs) + bh, heading = bhead, speed = bv, progress = bp;
    let doing = bd;
    if (u < 1) {
      doing = a.p[5];
      const jump = Math.hypot(bs - as, bx - ax) > 5 + span * 60;
      if (!jump) {
        // Through both points, leaving and arriving with the speed of each.
        const u2 = u * u, u3 = u2 * u, h1 = u3 - 2 * u2 + u, h2 = u3 - u2, w = 3 * u2 - 2 * u3;
        const most = 2 * Math.hypot(bs - as, bx - ax), av1 = Math.min(av * span, most), bv1 = Math.min(bv * span, most);
        s = as + (bs - as) * w + h1 * av1 * Math.cos(ahead) + h2 * bv1 * Math.cos(bhead);
        x = ax + (bx - ax) * w + h1 * av1 * Math.sin(ahead) + h2 * bv1 * Math.sin(bhead);
        // Heights are over the snow, which drops away at a cliff: what is smooth is the skier.
        const ya = groundY(ax, as) + ah, yb = groundY(bx, bs) + bh;
        y = ya + (yb - ya) * u;
        heading = ahead + (bhead - ahead) * u;
        speed = av + (bv - av) * u;
      } else { s = as; x = ax; y = groundY(ax, as) + ah; heading = ahead; speed = av; }
      progress = a.p[5] === bd ? ap + (bp - ap) * u : Math.min(1, ap + (doing >= Doing.Trick && doing < Doing.Crash ? (u * span) / 0.5 : 0));
    }
    const over = clamp(t - last.t, 0, PATIENCE);
    if (over > 0 && speed > 0.5) {
      // No news yet: on along the piste at the same speed.
      const next = s + speed * Math.cos(heading) * over;
      const dy = y - groundY(x, s);
      x += centerX(next) - centerX(s);
      s = next;
      y = groundY(x, s) + dy;
      if (doing >= Doing.Trick && doing < Doing.Crash) progress = Math.min(1, progress + over / 0.5);
    }
    const alt = Math.max(0, y - groundY(x, s));
    // Where news and guess disagree, slide from one to the other.
    const nextS = pose.s + speed * Math.cos(heading) * dt, nextX = pose.x + speed * Math.sin(heading) * dt;
    if (speed > 1 && Math.hypot(s - nextS, x - nextX) < 5) {
      const pull = 1 - Math.exp(-10 * dt);
      s = nextS + (s - nextS) * pull;
      x = nextX + (x - nextX) * pull;
      y = groundY(x, s) + alt;
    }
    const isTrick = doing >= Doing.Trick && doing < Doing.Crash;
    pose.sit = pose.face = pose.tip = 0;
    pose.x = x;
    pose.s = s;
    pose.alt = alt;
    pose.speed = speed;
    pose.heading = heading;
    pose.grounded = !isTrick && doing !== Doing.Air;
    pose.grind = doing === Doing.Ride && progress > 0.5;
    pose.wobble = doing === Doing.Wobble ? progress : 0;
    pose.trick = isTrick ? (((doing - Doing.Trick) % 6) as Trick) : Trick.None;
    pose.trickDir = doing >= Doing.Trick + 6 ? -1 : 1;
    pose.trickP = isTrick ? progress : 0;
    if (dt > 0) {
      const steady = Math.abs(s - wasS) < 5;
      pose.turnRate = steady ? damp(pose.turnRate, clamp((heading - wasHeading) / dt, -5, 5), 12, dt) : 0;
      pose.vy = pose.grounded || !steady ? 0 : damp(pose.vy, clamp((y - this.lastY) / dt + 0.35 * speed, -14, 8), 14, dt);
      pose.steer = clamp(heading * 1.1, -1, 1);
    }
    this.lastY = y;
    this.doing = doing;
    return Math.max(0, now - last.t - this.wait);
  }
}

const $ = (id: string) => document.getElementById(id)!;

export class Friends {
  private others = new Map<number, Friend>();
  private actors = new Map<number, Actor>();
  private bubbles = new Map<number, { el: HTMLElement; until: number; shift: number | null }>();
  private myDot: HTMLElement | null = null;
  private myTag: HTMLElement | null = null;
  private you = -1;
  /** They come on the chairlift during the count, in this order. */
  isArriving = false;
  private order: number[] = [];
  private goal = 1;
  private width = 0;
  private top = { line: 0, left: 0, right: 0, score: 0 };
  private shownPins = new Map<number, number>();
  private at = { x: 0, y: 0 };

  constructor(private view: View) {}

  get isOn() { return this.you >= 0; }

  begin(racers: Player[], you: number, goal: number) {
    this.end();
    this.you = you;
    this.goal = goal;
    this.order = racers.map(({ id }) => id);
    const dot = (id: number) => {
      const el = document.createElement('i');
      this.paint(el, id);
      $('dots').append(el);
      return el;
    };
    for (const { id, name } of racers) {
      if (id === you) continue;
      const tag = document.createElement('span');
      tag.textContent = name;
      this.paint(tag, id);
      $('tags').append(tag);
      const friend = new Friend(id, name, tag, dot(id), startX(racers, id));
      let actor = this.actors.get(id);
      if (!actor) this.actors.set(id, (actor = this.view.addActor(id)));
      actor.skier.reset();
      actor.tracks.clear();
      actor.fade.value = 0;
      friend.actor = actor;
      this.others.set(id, friend);
    }
    this.myTag = document.createElement('span');
    this.myTag.textContent = 'Tú';
    this.myTag.className = 'mine';
    this.paint(this.myTag, you);
    $('tags').append(this.myTag);
    this.myDot = dot(you);
    this.myDot.className += ' me';
    this.resize();
  }

  end() {
    for (const { actor } of this.others.values()) if (actor) actor.group.visible = false;
    this.others.clear();
    this.bubbles.clear();
    this.shownPins.clear();
    this.you = -1;
    this.myDot = this.myTag = null;
    for (const id of ['tags', 'dots', 'bubbles']) $(id).replaceChildren();
  }

  resize() {
    const line = $('dots').getBoundingClientRect(), score = $('distance').getBoundingClientRect();
    this.width = line.width;
    this.top = { line: line.bottom + 30, left: line.left - 30, right: line.right + 30, score: score.bottom + 24 };
  }

  /** The place and the line are at the top: no names there. */
  private isUnderNumbers(x: number, y: number) {
    const { top } = this;
    return y < 24 || (x < 130 && y < top.score) || (x > top.left && x < top.right && y < top.line);
  }

  hear(id: number, p: Position) { this.others.get(id)?.hear(p, performance.now() / 1000); }

  /** Who is still connected. */
  present(players: Player[]) {
    for (const f of this.others.values()) {
      f.isHere = players.some((p) => p.id === f.id);
      f.dot.classList.toggle('away', !f.isHere && !f.isDone);
    }
  }

  arrived(id: number) {
    const f = this.others.get(id);
    if (f) f.isDone = true;
  }
  nameOf(id: number) { return this.others.get(id)?.name ?? ''; }
  /** Names of those still on their way. */
  get pending() { return [...this.others.values()].filter((f) => f.isHere && !f.isDone).map((f) => f.name); }

  /** Skiers further down than this one, plus one. */
  placeOf(s: number) {
    let place = 1;
    for (const f of this.others.values()) if (f.isDone || f.progress > s) place++;
    return place;
  }

  /** A taunt over whoever sent it. */
  say(id: number, emote: number) {
    this.bubbles.get(id)?.el.remove();
    const el = document.createElement('div');
    this.paint(el, id);
    el.append(drawEmote(emote));
    $('bubbles').append(el);
    this.bubbles.set(id, { el, until: performance.now() + 2600, shift: null });
  }

  private paint(el: HTMLElement, id: number) {
    el.style.setProperty('--c', LOOKS[id].coat);
    el.style.setProperty('--t', LOOKS[id].trim);
    el.classList.toggle('dark', isDark(id));
  }

  /** Before drawing: puts everybody where they are. */
  update(dt: number, me: Pose) {
    if (!this.isOn) return;
    const now = performance.now() / 1000;
    for (const f of this.others.values()) {
      const actor = f.actor!, { skier } = actor, { pose } = f;
      const wasDoing = f.doing, wasFlying = !pose.grounded;
      const silence = f.follow(now, dt, this.goal);
      // As late as its news are going to be, so that going over to them does not show.
      if (this.isArriving && !f.samples.length) this.view.lift.carry(this.order.indexOf(f.id), pose, this.view.lift.t - f.behind);
      skier.isOnBoard = f.isOnBoard;
      const last = f.samples[f.samples.length - 1];
      if (last) f.progress = Math.max(f.isDone ? this.goal : 0, last.p[0] + (last.p[5] === Doing.Ride ? last.p[4] * Math.min(PATIENCE, now - last.t) : 0));
      const isAway = silence > GONE && !f.isDone;

      // Only what can be seen costs anything.
      this.view.toScreen(pose.x, groundY(pose.x, pose.s) + pose.alt + 1, pose.s, this.at);
      const { x, y } = this.at;
      const isNear = x > -90 && y > -90 && x < window.innerWidth + 90 && y < window.innerHeight + 90;
      const isCrash = f.doing >= Doing.Crash && f.doing < Doing.Up;
      if (isCrash && skier.crashT < 0) {
        const code = f.doing - Doing.Crash;
        if (isNear) {
          skier.update(0, pose, 0, this.view.viewDir);
          this.view.burst(pose.x, skier.group.position.y, pose.s, 26, 4.4);
        }
        skier.crash(pose, code >= 2, code % 2 ? 1 : -1);
      } else if (!isCrash && skier.crashT >= 0) skier.reset();

      const close = f.samples.length && Math.hypot(pose.x - me.x, pose.s - me.s) < 1.3 && f.doing !== Doing.Done ? 0.45 : 0;
      const blink = f.doing === Doing.Up && Math.sin(now * 38) > 0 ? 0.7 : 0;
      actor.fade.value = Math.max(blink, damp(actor.fade.value > 0.98 && !isAway ? 0.9 : actor.fade.value, isAway ? 1 : close, 7, dt));
      actor.group.visible = isNear && actor.fade.value < 0.97;
      if (!actor.group.visible) continue;
      skier.update(dt, pose, 0, this.view.viewDir);
      if (isCrash) continue;
      const { y: ground } = skier.group.position;
      if (f.samples.length) actor.tracks.update(pose, false, f.isOnBoard);
      if (wasFlying && pose.grounded && wasDoing !== Doing.Up) {
        skier.land(false);
        this.view.burst(pose.x, ground, pose.s, 7, 2.2, pose.speed * 0.4);
      }
      if (pose.grind) this.view.scrape(pose, ground, true, dt);
      else if (pose.grounded && dt > 0 && Math.random() < dt * (6 + Math.abs(pose.turnRate) * 16) * Math.min(1, pose.speed / 14)) {
        const side = -Math.sign(pose.heading) || 1;
        this.view.puff(pose.x + side * 0.25, ground + 0.1, pose.s - 0.4, side * (0.5 + Math.random() * 1.6), 0.7 + Math.random(), pose.speed * 0.35);
      }
    }
  }

  /** After drawing: names, taunts and the line, over the picture. */
  place(me: Pose) {
    if (!this.isOn) return;
    const { width } = this, taken: { x: number; y: number }[] = [];
    const along = (s: number) => clamp(s / this.goal, 0, 1) * width;
    const put = (el: HTMLElement, x: number, y: number) => { el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`; };
    const isStart = document.body.dataset.state === 'count';
    this.myTag?.classList.toggle('on', isStart);
    if (isStart) {
      const g = this.view.skier.group.position;
      this.view.toScreen(g.x, g.y + 2.75, g.z, this.at);
      taken.push({ x: this.at.x, y: this.at.y });
    }
    const heads = new Map<number, { x: number; y: number }>();
    const list = [...this.others.values()].filter((f) => f.actor!.group.visible)
      .map((f) => {
        const g = f.actor!.skier.group.position;
        this.view.toScreen(g.x, g.y + 2.75, g.z, this.at);
        return { f, x: this.at.x, y: this.at.y };
      })
      .sort((a, b) => b.y - a.y);
    for (const f of this.others.values()) {
      if (!f.actor!.group.visible) f.tag.classList.remove('on');
    }
    // Pins over the line, side by side when they go together.
    const pins = [...this.others.values()].map((f) => ({ f, x: along(f.progress) })).sort((a, b) => a.x - b.x);
    for (let pass = 0; pass < 6; pass++) {
      for (let i = 1; i < pins.length; i++) {
        const lack = 11 - (pins[i].x - pins[i - 1].x);
        if (lack > 0) { pins[i].x += lack / 2; pins[i - 1].x -= lack / 2; }
      }
    }
    for (const { f, x } of pins) {
      const shown = this.shownPins.get(f.id) ?? x, next = shown + (x - shown) * 0.2;
      this.shownPins.set(f.id, next);
      f.dot.style.transform = `translateX(${next.toFixed(1)}px) rotate(-45deg)`;
    }
    for (const spot of list) {
      // Names pile up instead of covering each other.
      for (let guard = 0; guard < 8; guard++) {
        const under = taken.find((o) => Math.abs(o.x - spot.x) < 52 && Math.abs(o.y - spot.y) < 21);
        if (!under) break;
        spot.y = under.y - 21;
      }
      taken.push(spot);
      const isIn = spot.x > 8 && spot.x < window.innerWidth - 8 && spot.y < window.innerHeight + 30 && !this.isUnderNumbers(spot.x, spot.y);
      spot.f.tag.classList.toggle('on', isIn && spot.f.actor!.fade.value < 0.6 || isIn && spot.f.doing === Doing.Up);
      put(spot.f.tag, spot.x, spot.y);
      if (isIn && !this.isUnderNumbers(spot.x, spot.y - 60)) heads.set(spot.f.id, { x: spot.x, y: spot.y - 22 });
    }
    if (this.myDot) this.myDot.style.transform = `translateX(${along(me.s).toFixed(1)}px)`;
    const g = this.view.skier.group.position;
    this.view.toScreen(g.x, g.y + 2.75, g.z, this.at);
    const mine = { x: this.at.x, y: this.at.y };
    heads.set(this.you, mine);
    if (this.myTag) put(this.myTag, mine.x, mine.y);

    const now = performance.now(), box = $('dots').getBoundingClientRect();
    const over: { x: number; y: number }[] = [];
    for (const [id, bubble] of this.bubbles) {
      if (now > bubble.until) {
        bubble.el.remove();
        this.bubbles.delete(id);
        continue;
      }
      const head = heads.get(id), f = this.others.get(id);
      // Over the head, or hanging from the dot when out of the picture.
      const wish = head ? { x: head.x, y: head.y - 4 } : { x: box.left + along(f?.progress ?? 0), y: box.bottom + 74 };
      const inside = (x: number) => clamp(x, 38, window.innerWidth - 38);
      // Several at once stand side by side. Each keeps the side it got.
      bubble.shift ??= [0, 66, -66, 132, -132, 198, -198].find((shift) => inside(wish.x + shift) === wish.x + shift
        && !over.some((o) => Math.abs(o.x - wish.x - shift) < 62 && Math.abs(o.y - wish.y) < 62)) ?? 0;
      const spot = { x: inside(wish.x + bubble.shift), y: wish.y };
      over.push(spot);
      put(bubble.el, spot.x, spot.y);
    }
  }
}
