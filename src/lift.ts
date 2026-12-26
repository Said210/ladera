// The chairlift at the top of the piste, and the way from one of its chairs to the start.
// Everything here follows from the time given to it, so an arrival can be paused, seen
// from another camera or joined halfway, and it always ends on the same spot.
import { DynamicDrawUsage, InstancedMesh, Matrix4, Quaternion, Vector3, type Scene, type ShaderMaterial } from 'three';
import { BACK, HANG, HINGE, cable, chair, chairBar, liftTower } from './models';
import { groundY } from './sim';
import { SCALE, SEAT, type Pose } from './skier';

/** Its way over the snow: mostly across the piste and a little uphill. */
const ACROSS = 0.9, UP = -Math.sqrt(1 - ACROSS * ACROSS);
/** It passes over the middle of the piste this far uphill of the start. */
const OVER = -2.6;
/** Metres from the snow to a seat there: the skis hang clear of it. */
const HEIGHT = 2.05;
const CLIMB = 0.36 * -UP, SAG = 0.02;
const SLOW = 1.8, FAST = 4; // m/s when somebody gets off, and otherwise
const TOWERS = [-14.5, 10.5];
const CHAIRS = 10, SPANS = 30, FROM = -36, TO = 24;
const GRAVITY = 15;
const GAP = 4.6; // metres between chairs with nobody on them

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (t: number) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); };

export interface Ride {
  /** Seconds until the first ones get off, in the air and until they stand on their marks. */
  off: number; flight: number; slide: number;
  /** Where the chairs are at the beginning, in metres, and how fast they go. */
  from: number; speed: number;
  /** Downhill speed when the skis touch the snow. 0: works it out to stop at the start line. */
  end: number;
}

/** Alone: into the run without stopping. */
export const FIRST: Ride = { off: 1.55, flight: 0.55, slide: 0, from: -4.6, speed: 0, end: 5 };
/** Trying again: only the drop from the chair. */
export const AGAIN: Ride = { off: 0.1, flight: 0.45, slide: 0, from: -0.18, speed: SLOW, end: 5 };
/** With friends: during the count, and still at the start line well before it ends. */
export const TOGETHER: Ride = { off: 1.85, flight: 0.5, slide: 0.75, from: -11, speed: 7, end: 0 };
/** Seconds of the count left when everybody is ready, and what it takes for an arrival to be worth it. */
export const READY = 0.45, ENOUGH = 2.4;
/** The strongest note of sound.go() comes this long after the call: as the skis touch the snow. */
export const TUNE = 0.42;
/** Each chair lets go a little after the one before it. */
const RIPPLE = 0.09;

interface Seat { chair: number; shift: number; mark: number }

export class Lift {
  private meshes: InstancedMesh[];
  private towers: InstancedMesh; private cables: InstancedMesh; private chairs: InstancedMesh; private bars: InstancedMesh;
  /** Which way across it goes: towards the camera, so that faces are seen. */
  private side = 1;
  private at: number[] = []; // each chair along the cable when the first ones get off
  private seats: Seat[] = [];
  private taken = 1; // chairs with somebody on them
  private m = new Matrix4(); private q = new Quaternion(); private turn = new Quaternion();
  private v = new Vector3(); private one = new Vector3(1, 1, 1);
  private clock = 0;
  /** The arrival going on and its seconds so far. */
  ride: Ride = FIRST;
  t = 0;
  /** Somebody else sets the time. Otherwise it goes on by itself. */
  isHeld = true;
  /** Where it would only be in the way. */
  isPutAway = false;

  constructor(scene: Scene, solid: ShaderMaterial, shadow: ShaderMaterial) {
    const make = (geo: ReturnType<typeof chair>, cap: number, hasShadow = true) => {
      const mesh = new InstancedMesh(geo, solid, cap), shade = new InstancedMesh(geo, shadow, cap);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      shade.instanceMatrix = mesh.instanceMatrix;
      mesh.renderOrder = 3;
      shade.renderOrder = 2;
      mesh.frustumCulled = shade.frustumCulled = false;
      shade.visible = hasShadow;
      mesh.add(shade);
      mesh.matrixAutoUpdate = shade.matrixAutoUpdate = false;
      scene.add(mesh);
      return mesh;
    };
    this.towers = make(liftTower(), TOWERS.length);
    this.cables = make(cable(), SPANS * 2, false);
    this.chairs = make(chair(), CHAIRS);
    this.bars = make(chairBar(), CHAIRS);
    this.meshes = [this.towers, this.cables, this.chairs, this.bars];
    this.plan([]);
  }

  /** Out of sight costs nothing. */
  show(isVisible: boolean) { for (const mesh of this.meshes) mesh.visible = isVisible && !this.isPutAway; }

  /** Turns everything to suit the camera. */
  lay(side: number) {
    this.side = side;
    TOWERS.forEach((d, i) => {
      this.spot(d, this.v);
      this.towers.setMatrixAt(i, this.m.compose(this.v, this.turn.setFromAxisAngle(this.one.set(0, 1, 0), this.yaw + (side < 0 ? Math.PI : 0)), this.one.set(1, 1, 1)));
    });
    const a = new Vector3(), b = new Vector3(), x = new Vector3(), y = new Vector3();
    for (let i = 0; i < SPANS; i++) {
      const step = (TO - FROM) / SPANS;
      this.spot(FROM + step * i, a);
      this.spot(FROM + step * (i + 1), b);
      const back = this.v.set(UP * side, 0, -ACROSS).multiplyScalar(BACK).clone();
      y.copy(b).sub(a);
      x.set(-y.z, 0, y.x).normalize();
      this.m.makeBasis(x, new Vector3().crossVectors(y, x).normalize(), y).setPosition(a.add(b).multiplyScalar(0.5));
      this.cables.setMatrixAt(i, this.m);
      this.cables.setMatrixAt(SPANS + i, this.m.setPosition(a.add(back)));
    }
    this.one.set(1, 1, 1);
    this.towers.instanceMatrix.needsUpdate = this.cables.instanceMatrix.needsUpdate = true;
  }

  /** Is this point of the snow under the cables? No trees there. */
  isUnder(x: number, z: number) {
    const dx = x, dz = z - OVER, along = dx * ACROSS * this.side + dz * UP, off = dx * UP * this.side - dz * ACROSS;
    return along > FROM && along < TO && off > -2.2 && off < BACK + (Math.abs(dx) < 7 ? 3.4 : 1.6);
  }

  /** The way a chair faces. */
  private get yaw() { return Math.atan2(ACROSS * this.side, UP); }

  /** The cable, this many metres further than where it passes over the middle. */
  private spot(d: number, out: Vector3) {
    return out.set(ACROSS * this.side * d, groundY(0, OVER) + HEIGHT + HANG + CLIMB * d + SAG * d * d, OVER + UP * d);
  }

  // --- Who comes on it -------------------------------------------------------

  /** Where each one has to stand, metres from the middle. Two on each chair, next to each other at the start too. */
  private plan(marks: number[]) {
    const order = marks.map((mark, i) => ({ mark, i })).sort((a, b) => a.mark - b.mark);
    this.at = [];
    this.seats = [];
    for (let k = 0; k < order.length; k += 2) {
      const pair = order.slice(k, k + 2), middle = pair.reduce((sum, p) => sum + p.mark, 0) / pair.length;
      for (const { mark, i } of pair) this.seats[i] = { chair: this.at.length, mark, shift: pair.length < 2 ? 0 : Math.sign(mark - middle) * 0.45 };
      this.at.push(middle / ACROSS); // turned by the side below, like the marks
    }
    this.taken = this.at.length;
  }

  private place(chair: number) { return this.at[chair] * this.side; }

  /** Metres that all chairs have moved, 0 when the first ones get off. */
  private moved(ride: Ride, t: number) {
    const u = t - ride.off;
    if (u >= 0) return u < 1.1 ? SLOW * u + (FAST - SLOW) * u * u / 2.2 : SLOW * 1.1 + (FAST - SLOW) * 0.55 + FAST * (u - 1.1);
    if (t < 0) return ride.from + ride.speed * t;
    // Slows down for the passengers, as they do.
    const k = clamp(t / ride.off, 0, 1), k2 = k * k, k3 = k2 * k;
    return ride.from * (1 - 3 * k2 + 2 * k3) + ride.speed * ride.off * (k - 2 * k2 + k3) + SLOW * ride.off * (k3 - k2);
  }

  /** When this chair lets go. The one that goes in front is the first. */
  private release(ride: Ride, chair: number) {
    return ride.off + RIPPLE * (this.side > 0 ? this.taken - 1 - chair : chair);
  }

  private swing(t: number, chair: number) { return 0.075 * Math.sin(t * 2.5 + chair * 1.3) + 0.02 * Math.sin(t * 4.1 + chair); }

  /** Gets ready for one more arrival. No marks: nobody comes, the chairs just hang there. */
  begin(ride: Ride, marks: number[]) {
    this.plan(marks);
    this.ride = ride;
    this.t = 0;
    this.isPutAway = false;
    this.isHeld = true;
  }

  /** Seconds until everybody stands on their mark. */
  get length() { return this.ride.off + this.ride.flight + this.ride.slide + RIPPLE * Math.max(0, this.taken - 1); }
  get isOver() { return this.t >= this.length; }
  /** From when it is let go until the skis of the first one touch the snow. */
  get touch() { return this.ride.off + this.ride.flight; }

  /** Draws the chairs. They keep swinging while they stand still. */
  update(dt: number) {
    this.clock += dt;
    if (!this.isHeld) this.t += dt;
    if (!this.chairs.visible) return;
    const { ride, t, clock } = this;
    const moved = this.moved(ride, t), ends = this.at.map((_, k) => this.place(k)), first = Math.min(...ends, ...(ends.length ? [] : [0])), last = Math.max(...ends, ...(ends.length ? [] : [-GAP]));
    const one = this.one.set(1, 1, 1);
    let n = 0;
    const put = (d: number, k: number, isOpen: number) => {
      if (n === CHAIRS || d < FROM || d > TO) return;
      this.spot(d, this.v);
      this.hang(clock, k);
      this.chairs.setMatrixAt(n, this.m.compose(this.v, this.q, one));
      const [x, y, z] = HINGE;
      this.v.add(this.one.set(x, y, z).applyQuaternion(this.q));
      one.set(1, 1, 1);
      this.bars.setMatrixAt(n++, this.m.compose(this.v, this.q.multiply(this.turn.setFromAxisAngle(this.one.set(1, 0, 0), -1.95 * isOpen)), one.set(1, 1, 1)));
    };
    ends.forEach((d, k) => { const off = this.release(ride, k); put(d + moved, k, smooth((t - off + 0.5) / 0.36)); });
    for (let k = 0; k < CHAIRS - this.taken; k++) {
      // Empty ones follow, for as long as there is something to see.
      put(k === 0 ? last + GAP + moved : first - GAP * k + moved, 5 + k, 0);
    }
    this.chairs.count = this.bars.count = n;
    for (const { children } of [this.chairs, this.bars]) (children[0] as InstancedMesh).count = n;
    this.chairs.instanceMatrix.needsUpdate = this.bars.instanceMatrix.needsUpdate = true;
  }

  /** How a chair hangs, in q. */
  private hang(clock: number, chair: number) {
    this.q.setFromAxisAngle(this.one.set(0, 1, 0), this.yaw).multiply(this.turn.setFromAxisAngle(this.one.set(1, 0, 0), this.swing(clock, chair)));
    this.one.set(1, 1, 1);
  }

  /** Puts somebody where they are at this moment: on the chair, in the air or on the way to the mark. */
  carry(i: number, p: Pose) {
    const { ride, t, clock } = this;
    const seat = this.seats[i], off = this.release(ride, seat.chair), u = t - off;
    const mark = seat.mark, turned = this.yaw;
    p.heading = p.turnRate = p.wobble = p.prep = 0;
    if (u >= ride.flight + ride.slide) {
      Object.assign(p, { x: mark, s: 0, alt: 0, vy: 0, grounded: true, sit: 0, face: 0, speed: ride.end });
      return;
    }
    // Where the seat is now, or was when it was left behind.
    const at = Math.min(t, off);
    this.spot(this.place(seat.chair) + this.moved(ride, at), this.v);
    this.hang(clock, seat.chair);
    // One of two sits a little to its side: the one who stands further on goes on the side of the valley.
    const { x, y, z } = this.one.set(-seat.shift, -HANG + 0.15 - SEAT * SCALE, 0.12).applyQuaternion(this.q).add(this.v);
    this.one.set(1, 1, 1);
    if (u < 0) {
      Object.assign(p, { x, s: z, alt: y - groundY(x, z), vy: 0, grounded: false, sit: 1, face: turned, tip: this.swing(clock, seat.chair), speed: 2 });
      return;
    }
    const line = ride.end ? 0 : clamp(z + 0.5, -1.3, -0.3), end = ride.end || (-2 * line) / ride.slide, { flight } = ride;
    if (u < flight) {
      const k = u / flight, k2 = k * k, k3 = k2 * k, h = 1 - 3 * k2 + 2 * k3, back = (k - 2 * k2 + k3) * flight * SLOW;
      p.x = mark + (x - mark) * h + back * ACROSS * this.side * 0.6;
      p.s = line + (z - line) * h + back * UP + (k3 - k2) * flight * end;
      // A push off the seat, and down like any other jump.
      const top = y - groundY(x, z), up = GRAVITY * flight / 2 - top / flight;
      p.alt = Math.max(0, top + up * u - (GRAVITY * u * u) / 2);
      p.vy = up - GRAVITY * u;
      p.grounded = false;
      p.sit = 1 - smooth(k / 0.5);
      p.face = turned * (1 - smooth(k * 1.08));
      p.tip = 0;
      p.speed = 3;
      return;
    }
    const w = u - flight;
    Object.assign(p, { x: mark, s: line + end * w - (end * w * w) / (2 * ride.slide), alt: 0, vy: 0, grounded: true, sit: 0, face: 0, speed: end * (1 - w / ride.slide) });
  }
}
