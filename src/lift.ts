// The chairlift at the top. It comes over the ridge behind the start, lets everybody off,
// and goes round a wheel and back up beside the way it came. Everything here follows from the time,
// so all screens of a party show the same arrival, and it always ends on the same spot.
import { DynamicDrawUsage, InstancedMesh, Matrix4, Quaternion, Vector3, type Scene, type ShaderMaterial } from 'three';
import { BACK, HANG, HINGE, WHEEL, cable, chair, chairBar, liftTower, liftWheel, liftPost, shadeOf } from './models';
import { groundY } from './sim';
import { SCALE, SEAT, type Pose } from './skier';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
/** How far down the piste a point of the cable is, from where people get off. */
const uphill = (d: number) => (d < TURN ? d : TURN - Math.max(0, d - TURN - HALF));
const smooth = (t: number) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); };

/** Metres along the cable count from where people get off: there it is this far up the piste. */
const OVER = -2.6;
const HEIGHT = 2.05; // of the seat over the snow, there
/** Where the turn begins. Its radius is that of the wheel. */
const TURN = 1.7;
/** Chairs go slowly past the people and speed up again once they are off. */
const SLOW = 1.8, FAST = 4;
const TOWER = -10.5;
const HALF = Math.PI * WHEEL; // metres around the wheel
const CHAIRS = 20, SPANS = 64, FROM = -34, TO = 2 * TURN + HALF - FROM;
const GRAVITY = 15;
/** Metres between two chairs, and between two with people on them. */
const GAP = 4.6, CLOSE = 2.7;
/**
 * The camera has no perspective, so what is further along the cable is made smaller: this is
 * what tells that the chairs come from far away. The part next to the start keeps its size.
 */
const shrink = (d: number) => 1 / (1 + 0.052 * Math.max(0, -4.7 - uphill(d)));

/** One arrival. Everybody crosses the start line at the same moment, off + flight, already skiing. */
export interface Ride {
  /** Seconds until those of the first chair get off, and in the air. */
  off: number; flight: number;
  /** Where the chairs are at the beginning, in metres, and how fast they go. */
  from: number; speed: number;
  /** Downhill speed on the start line. */
  end: number;
}

/** Alone: into the run without stopping. */
export const FIRST: Ride = { off: 1.55, flight: 0.55, from: -4.6, speed: 0, end: 5 };
/** Trying again: only the drop from the chair. */
export const AGAIN: Ride = { off: 0.1, flight: 0.45, from: -0.18, speed: SLOW, end: 5 };
/** With friends: the count ends as the skis of the first chair touch the snow, and the rest come past it. */
export const TOGETHER: Ride = { off: 2.6, flight: 0.55, from: -2.6 * SLOW, speed: SLOW, end: 5 };
/** Seconds of the count that it takes for an arrival to be worth it. */
export const ENOUGH = 2.4;
/** The strongest note of sound.go() comes this long after the call: as the skis touch the snow. */
export const TUNE = 0.42;
/** The further back a chair is, the sooner its people get off: they have a longer way to the start. */
const SOONER = 0.72;

interface Seat { chair: number; shift: number; mark: number }

export class Lift {
  private meshes: InstancedMesh[];
  private towers: InstancedMesh; private cables: InstancedMesh; private chairs: InstancedMesh; private bars: InstancedMesh;
  private post: InstancedMesh; private wheel: InstancedMesh;
  /** On which side it goes back up, 1 or -1 in x. */
  private out = 1;
  /** How much the cables sag: the hill bends away under them, more on wide screens. */
  private sag = 0.03;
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
    const make = (geo: ReturnType<typeof chair>, cap: number, isCable = false) => {
      const mesh = new InstancedMesh(geo, solid, cap), shade = new InstancedMesh(shadeOf(geo), shadow, cap);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      shade.instanceMatrix = mesh.instanceMatrix;
      mesh.renderOrder = 3;
      shade.renderOrder = 2;
      mesh.frustumCulled = shade.frustumCulled = false;
      shade.visible = !isCable;
      mesh.add(shade);
      mesh.matrixAutoUpdate = shade.matrixAutoUpdate = false;
      scene.add(mesh);
      return mesh;
    };
    this.towers = make(liftTower(), 1);
    this.cables = make(cable(), SPANS, true);
    this.chairs = make(chair(), CHAIRS);
    this.bars = make(chairBar(), CHAIRS);
    this.post = make(liftPost(), 1);
    this.wheel = make(liftWheel(), 1);
    this.meshes = [this.towers, this.cables, this.chairs, this.bars, this.post, this.wheel];
    this.plan([]);
  }

  /** Out of sight costs nothing. */
  show(isVisible: boolean) { for (const mesh of this.meshes) mesh.visible = isVisible && !this.isPutAway; }

  /** Turns everything to suit the camera: the way back up goes on the side where it hides less. */
  lay(yaw: number, isTall: boolean) {
    this.out = -Math.sign(yaw);
    this.sag = isTall ? 0.03 : 0.036;
    const a = new Vector3(), b = new Vector3(), along = new Vector3(), aside = new Vector3(), up = new Vector3();
    this.spot(TOWER, a);
    this.towers.setMatrixAt(0, this.m.compose(a, this.turn.setFromAxisAngle(up.set(0, 1, 0), this.out < 0 ? Math.PI : 0), b.setScalar(shrink(TOWER))));
    this.spot(TURN, a);
    this.post.setMatrixAt(0, this.m.makeTranslation(a.x + this.out * WHEEL, a.y, a.z));
    const step = (TO - FROM) / SPANS;
    for (let i = 0; i < SPANS; i++) {
      const d = FROM + step * i, thick = shrink(d + step / 2);
      this.spot(d, a);
      this.spot(d + step, b);
      along.copy(b).sub(a);
      aside.set(-along.z, 0, along.x).normalize();
      up.crossVectors(along, aside).normalize();
      this.m.makeBasis(aside.multiplyScalar(thick), up.multiplyScalar(thick), along).setPosition(a.add(b).multiplyScalar(0.5));
      this.cables.setMatrixAt(i, this.m);
    }
    for (const { instanceMatrix } of [this.towers, this.cables, this.post]) instanceMatrix.needsUpdate = true;
  }

  /** Is this point of the snow under the cables, or on the way of a group to the start? No trees there. */
  isUnder(x: number, z: number) {
    const inside = x * this.out;
    if (z > OVER + TURN + 4 || z < OVER + FROM) return false;
    if (inside > -2.4 && inside < BACK + 1.8) return true;
    return this.taken > 1 && z > OVER - CLOSE * this.taken - 5 && Math.abs(x) < 6.8;
  }

  /** The way a chair faces at this point of the cable. */
  private heading(d: number) { return this.out * Math.PI * clamp((d - TURN) / HALF, 0, 1); }

  /** The cable, this many metres further than where people get off. */
  private spot(d: number, out: Vector3) {
    const way = Math.abs(this.heading(d)), at = uphill(d), near = Math.max(at, TOWER), far = at - near, climb = -0.08;
    // The two cables come closer together with the distance, like everything else.
    out.x = this.out * (way < Math.PI ? WHEEL * (1 - Math.cos(way)) : BACK * shrink(d));
    out.z = OVER + at + WHEEL * Math.sin(way);
    // It hangs from the tower to the wheel, and after the tower it goes over the ridge.
    const u = Math.min(0, near - TURN);
    out.y = groundY(0, OVER) + HEIGHT + HANG + climb * u + this.sag * u * u + 0.3 * (climb + 2 * this.sag * u) * far;
    return out;
  }

  // --- Who comes on it -------------------------------------------------------

  /**
   * Where each one starts, metres from the middle. Two on each chair: those of the first one go to
   * the places in the middle and the rest pass them by the outside, so that nobody crosses anybody.
   */
  private plan(marks: number[]) {
    const order = marks.map((mark, i) => ({ mark, i })).sort((a, b) => a.mark - b.mark);
    this.seats = [];
    this.taken = Math.ceil(order.length / 2);
    for (let k = 0; k < this.taken; k++) {
      const last = this.taken - 1 - k, left = order[last], right = order[order.length - 1 - last], isPair = left !== right;
      this.seats[left.i] = { chair: k, mark: left.mark, shift: isPair ? -0.45 : 0 };
      if (isPair) this.seats[right.i] = { chair: k, mark: right.mark, shift: 0.45 };
    }
  }

  /** Metres that all chairs have moved, 0 when the first ones get off. */
  private moved(ride: Ride, t: number) {
    const u = t - ride.off;
    if (u >= 0) return u < 1.1 ? SLOW * u + (FAST - SLOW) * u * u / 2.2 : SLOW * 1.1 + (FAST - SLOW) * 0.55 + FAST * (u - 1.1);
    if (t < 0) return ride.from + ride.speed * t;
    // Slows down for the passengers, as they do.
    const k = clamp(t / ride.off, 0, 1), k2 = k * k, k3 = k2 * k;
    return ride.from * (1 - 3 * k2 + 2 * k3) + ride.speed * ride.off * (k - 2 * k2 + k3) + SLOW * ride.off * (k3 - k2);
  }

  /** When its people get off this chair. */
  private release(ride: Ride, chair: number) { return ride.off - SOONER * chair; }

  private swing(t: number, chair: number) { return 0.075 * Math.sin(t * 2.5 + chair * 1.3) + 0.02 * Math.sin(t * 4.1 + chair); }

  /** Gets ready for one more arrival. No marks: nobody comes, the chairs just hang there. */
  begin(ride: Ride, marks: number[]) {
    this.plan(marks);
    this.ride = ride;
    this.t = 0;
    this.isPutAway = false;
    this.isHeld = true;
  }

  /** Seconds until the start line: the first ones touch the snow right on it. */
  get touch() { return this.ride.off + this.ride.flight; }

  /** Draws the chairs. They keep swinging while they stand still. */
  update(dt: number) {
    this.clock += dt;
    if (!this.isHeld) this.t += dt;
    if (!this.chairs.visible) return;
    const { ride, t, clock, one } = this, moved = this.moved(ride, t);
    let n = 0;
    const put = (d: number, k: number, isOpen: number) => {
      if (n === CHAIRS || d < FROM || d > TO) return;
      const size = shrink(d);
      this.spot(d, this.v);
      this.hang(clock, k, d);
      this.chairs.setMatrixAt(n, this.m.compose(this.v, this.q, one.setScalar(size)));
      const [x, y, z] = HINGE;
      this.v.add(one.set(x, y, z).multiplyScalar(size).applyQuaternion(this.q));
      this.bars.setMatrixAt(n++, this.m.compose(this.v, this.q.multiply(this.turn.setFromAxisAngle(one.set(1, 0, 0), -1.95 * isOpen)), one.setScalar(size)));
    };
    for (let k = 0; k < this.taken; k++) put(moved - CLOSE * k, k, smooth((t - this.release(ride, k) + 0.5) / 0.36));
    // Empty ones before and after, for as long as there is something to see.
    for (let k = 1, d = moved + GAP; d < TO; k++, d += GAP) put(d, 5 + k, 0);
    for (let k = 1, d = moved - CLOSE * Math.max(0, this.taken - 1) - (this.taken ? GAP : 0); d > FROM; k++, d -= GAP) put(d, 11 + k, 0);
    this.chairs.count = this.bars.count = n;
    for (const { children } of [this.chairs, this.bars]) (children[0] as InstancedMesh).count = n;
    this.spot(TURN, this.v);
    this.v.x += this.out * WHEEL;
    this.wheel.setMatrixAt(0, this.m.compose(this.v, this.q.setFromAxisAngle(one.set(0, 1, 0), (this.out * moved) / WHEEL), one.set(1, 1, 1)));
    this.chairs.instanceMatrix.needsUpdate = this.bars.instanceMatrix.needsUpdate = this.wheel.instanceMatrix.needsUpdate = true;
  }

  /** How a chair hangs, in q. */
  private hang(clock: number, chair: number, d: number) {
    this.q.setFromAxisAngle(this.one.set(0, 1, 0), this.heading(d)).multiply(this.turn.setFromAxisAngle(this.one.set(1, 0, 0), this.swing(clock, chair)));
    this.one.set(1, 1, 1);
  }

  /** Puts somebody where they are at this moment, or were at t: on the chair, in the air or on the way to the start. */
  carry(i: number, p: Pose, t = this.t) {
    const { ride, clock } = this, { flight, end } = ride;
    const seat = this.seats[i], { mark } = seat, off = this.release(ride, seat.chair), u = t - off, slide = this.touch - off - flight;
    p.heading = p.turnRate = p.wobble = p.prep = 0;
    p.size = 1;
    if (u >= flight + slide) {
      // On down the piste, for as long as nobody says anything better.
      Object.assign(p, { x: mark, s: end * Math.min(0.8, u - flight - slide), alt: 0, vy: 0, grounded: true, sit: 0, face: 0, tip: 0, speed: end });
      return;
    }
    // Where the seat is now, or was when it was left behind.
    const d = this.moved(ride, Math.min(t, off)) - CLOSE * seat.chair, size = shrink(d);
    this.spot(d, this.v);
    this.hang(clock, seat.chair, d);
    const { x, y, z } = this.one.set(seat.shift * size, (-HANG + 0.15 - SEAT * SCALE) * size, 0.12 * size).applyQuaternion(this.q).add(this.v);
    this.one.set(1, 1, 1);
    if (u < 0) {
      Object.assign(p, { x, s: z, alt: y - groundY(x, z), vy: 0, grounded: false, sit: 1, face: this.heading(d), tip: this.swing(clock, seat.chair), speed: 2, size });
      return;
    }
    // Over to the mark little by little, all the way from the chair.
    const total = flight + slide, w = u / total, aside = mark - x, line = slide > 0.05 ? z + flight * 4.2 : 0;
    p.x = x + aside * smooth(w);
    p.tip = 0;
    // Down the hill from there, at a pace that ends up being that of the start.
    const pace = slide > 0.05 ? (2 * -line) / slide - end : end;
    if (u < flight) {
      const k = u / flight, k2 = k * k, k3 = k2 * k, h = 1 - 3 * k2 + 2 * k3;
      p.s = line + (z - line) * h + (k - 2 * k2 + k3) * flight * SLOW + (k3 - k2) * flight * pace;
      // A push off the seat, and down like any other jump.
      const top = y - groundY(x, z), up = GRAVITY * flight / 2 - top / flight;
      p.alt = Math.max(0, top + up * u - (GRAVITY * u * u) / 2);
      p.vy = up - GRAVITY * u;
      p.grounded = false;
      p.sit = 1 - smooth(k / 0.5);
      p.speed = 3;
    } else {
      const v = u - flight;
      p.speed = pace + ((end - pace) * v) / slide;
      Object.assign(p, { s: line + pace * v + ((end - pace) * v * v) / (2 * slide), alt: 0, vy: 0, grounded: true, sit: 0 });
    }
    p.size = slide > 0.05 ? shrink(p.s - OVER) : size + (1 - size) * smooth(u / flight);
    p.face = 0;
    p.heading = clamp(Math.atan2((aside * 6 * w * (1 - w)) / total, Math.max(4, p.speed)), -0.8, 0.8);
  }
}
