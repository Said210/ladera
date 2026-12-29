import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Group, Mesh, OctahedronGeometry, Vector3,
  type ShaderMaterial,
} from 'three';
import { SLOPE, Trick, groundY, lipY } from './sim';
import { Builder, LOOKS, SCARF_ROWS, STANCE, arm, head, leg, ski, snowboard, torso, type Look, shadeOf } from './models';

const PITCH = Math.atan(SLOPE);
const NODES = SCARF_ROWS;
const SEG = 0.2;
/** Half the width of a furry scarf along its tail, which ends in a point. */
const TAIL = [0.1, 0.13, 0.17, 0.2, 0.22, 0.23, 0.23, 0.2, 0.14, 0.03];
export const SCALE = 1.16;

const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));

export interface Pose {
  x: number; s: number; alt: number;
  heading: number; turnRate: number; speed: number; vy: number;
  grounded: boolean;
  steer: number;
  /** Crouch before a hop, 0..1, and what is left of a bad landing, 1..0. */
  prep: number;
  wobble: number;
  trick: Trick;
  /** Progress of the trick, 0..1. */
  trickP: number;
  trickDir: number;
  /** Sliding along a rail or a fence. */
  grind?: boolean;
  /** On the chairlift: how much it is sitting, 0..1, how far it is turned away from its heading, and the swing. */
  sit?: number;
  face?: number;
  tip?: number;
  /** Smaller than life while it is still far away on the lift. 1 when missing. */
  size?: number;
}

/** The parts whose colours change, made once for each look. */
const wardrobe = new Map<Look, BufferGeometry[]>();
const clothes = (look: Look) => {
  let set = wardrobe.get(look);
  if (!set) wardrobe.set(look, (set = [torso(look), head(look), arm(-1, look), arm(1, look), ski(look), snowboard(look), arm(-1, look, false), arm(1, look, false)]));
  return set;
};

/** The same parts, by their place in the wardrobe, for somebody on a board: no poles, and one plank instead of two. */
const ON_BOARD: Record<number, number> = { 2: 6, 3: 7, 4: 5 };
/** On a board the body looks across the way it goes, on the side of whoever is watching. */
const SIDEWAYS = 1.18;

/** Loose piece after a crash. */
interface Debris { obj: Group; v: Vector3; spin: Vector3; rest: boolean }

const TAU = Math.PI * 2;
/** From the skis up to the hips when sitting. */
export const SEAT = 0.84;
/** Middle of the body: flips turn around it, not around the skis. */
const PIVOT = 0.78;
/** Winds up a little, snaps through the middle and settles. */
const snap = (p: number) => {
  const s = p * p * (3 - 2 * p);
  return s + 0.07 * Math.sin(p * TAU) * (p < 0.5 ? -1 : -0.6);
};
const wrap = (a: number) => a - TAU * Math.round(a / TAU);

const tmp = new Vector3();
const side = new Vector3();
const seg = new Vector3();

export class Skier {
  readonly group = new Group();
  private pivot = new Group(); // tricks turn this
  private frame = new Group(); // and everything hangs from here
  private hips = new Group();
  private torso = new Group();
  private head = new Group();
  private arms = [new Group(), new Group()];
  private legs = [new Group(), new Group()];
  private skis = [new Group(), new Group()];
  private stars = new Group();
  private debris: Debris[] = [];

  private lean = 0;
  private crouch = 0.3;
  private air = 0;
  private squash = 0;
  private grind = 0; // how far turned across a rail, and to which side
  private grindDir = 1;
  private hold = 0; // how far into a trick's pose
  private pose: Trick = Trick.None;
  private poseDir = 1;
  private time = 0;

  // Crash motion
  crashT = -1;
  private base = new Vector3();
  private vel = new Vector3();
  private tumble = false;
  private yaw = 0;
  private sit = 0;
  onThud: ((strength: number) => void) | null = null;
  /** Drawn bigger on a shared screen. */
  scale = SCALE;

  // Scarf: a verlet rope kept relative to the skier, so high speeds stay stable.
  private rope = new Float32Array(NODES * 3);
  private prev = new Float32Array(NODES * 3);
  private ropeAcc = 0;
  private scarfMesh: Mesh;
  private scarfPos: BufferAttribute;
  private scarfCol: BufferAttribute;
  /** Meshes with their place in the wardrobe. */
  private dressed: { mesh: Mesh; part: number }[] = [];
  private look: Look;
  private hasBoard = false;
  private facing = 1; // 1: left foot in front, -1: the right one
  private lastX = 0;

  constructor(private scene: Group, material: ShaderMaterial, shadow: ShaderMaterial, look = LOOKS[0]) {
    this.look = look;
    const put = (parent: Group, geo: BufferGeometry) => {
      const mesh = new Mesh(geo, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      const shade = new Mesh(shadeOf(geo), shadow);
      shade.userData.isShade = true;
      shade.frustumCulled = false;
      shade.renderOrder = 2;
      parent.add(mesh, shade);
      return [mesh, shade];
    };
    const wear = (parent: Group, part: number) => {
      for (const mesh of put(parent, clothes(look)[part])) this.dressed.push({ mesh, part });
    };
    wear(this.torso, 0);
    wear(this.head, 1);
    this.arms.forEach((a, i) => wear(a, 2 + i));
    const shin = leg();
    this.legs.forEach((l) => put(l, shin));
    this.skis.forEach((s) => wear(s, 4));
    for (let i = 0; i < 3; i++) {
      const star = new Group();
      put(star, new Builder().add(new OctahedronGeometry(0.12, 0), '#ffd23f', [0, 0, 0], { glow: 0.9 }).build());
      star.position.set(Math.cos((i / 3) * 6.283) * 0.42, 0, Math.sin((i / 3) * 6.283) * 0.42);
      this.stars.add(star);
    }

    this.head.position.y = 0.78;
    this.arms[0].position.set(-0.29, 0.66, 0);
    this.arms[1].position.set(0.29, 0.66, 0);
    this.torso.add(this.head, ...this.arms);
    this.hips.add(this.torso);
    this.frame.add(this.hips, ...this.legs, ...this.skis);
    this.frame.position.y = -PIVOT;
    this.pivot.position.y = PIVOT;
    this.pivot.rotation.order = 'ZXY';
    this.pivot.add(this.frame);
    this.group.add(this.pivot);
    this.group.rotation.order = 'YXZ';
    this.group.scale.setScalar(SCALE);

    // Scarf ribbon
    const g = new BufferGeometry();
    this.scarfPos = new BufferAttribute(new Float32Array(NODES * 6), 3);
    this.scarfPos.setUsage(DynamicDrawUsage);
    const nor = new Float32Array(NODES * 6);
    const idx: number[] = [];
    for (let i = 0; i < NODES; i++) {
      for (let k = 0; k < 2; k++) {
        nor.set([0.2, 0.9, 0.4], (i * 2 + k) * 3);
      }
      if (i) idx.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2 - 1, i * 2 + 1, i * 2);
    }
    g.setAttribute('position', this.scarfPos);
    g.setAttribute('normal', new BufferAttribute(nor, 3));
    this.scarfCol = new BufferAttribute(new Float32Array(NODES * 8), 4);
    g.setAttribute('aCol', this.scarfCol);
    g.setIndex(idx);
    const ribbon = material.clone();
    ribbon.uniforms = material.uniforms;
    ribbon.side = DoubleSide;
    const ribbonShadow = shadow.clone();
    ribbonShadow.uniforms = shadow.uniforms;
    ribbonShadow.side = DoubleSide;
    this.scarfMesh = new Mesh(g, ribbon);
    this.scarfMesh.frustumCulled = false;
    this.scarfMesh.renderOrder = 3;
    const scarfShade = new Mesh(g, ribbonShadow);
    scarfShade.frustumCulled = false;
    scarfShade.renderOrder = 2;
    this.scarfMesh.add(scarfShade);

    scene.add(this.group, this.scarfMesh, this.stars);
    this.wear(look);
    this.reset();
  }

  /** Changes the clothes. */
  wear(look: Look) {
    const last = this.look;
    this.look = look;
    this.dress();
    // Bought clothes are made for this skier alone: trying on many would fill the memory.
    if (last !== look && !LOOKS.includes(last)) {
      wardrobe.get(last)?.forEach((geo) => geo.dispose());
      wardrobe.delete(last);
    }
    const c = new Color();
    for (let i = 0; i < NODES * 2; i++) {
      const row = i >> 1, stripe = row === NODES - 2 || row === NODES - 4;
      if (look.scarf) c.set(look.scarf.rows[row]);
      else c.set(look.trim).multiplyScalar(stripe ? 0.66 : 1);
      this.scarfCol.setXYZW(i, c.r, c.g, c.b, 0);
    }
    this.scarfCol.needsUpdate = true;
  }

  /** On one board or on two skis. It only looks different: everybody goes down the same way. */
  get isOnBoard() { return this.hasBoard; }
  set isOnBoard(isOn: boolean) {
    if (isOn === this.hasBoard) return;
    this.hasBoard = isOn;
    this.dress();
    if (this.crashT < 0) this.reset();
  }

  private dress() {
    const set = clothes(this.look);
    for (const { mesh, part } of this.dressed) {
      const geo = set[(this.hasBoard && ON_BOARD[part]) || part];
      mesh.geometry = mesh.userData.isShade ? shadeOf(geo) : geo;
    }
    this.skis[1].visible = !this.hasBoard;
  }

  reset() {
    for (const d of this.debris) this.frame.add(d.obj);
    this.debris.length = 0;
    this.skis.forEach((s, i) => {
      s.position.set(this.hasBoard ? 0 : i ? 0.17 : -0.17, 0, 0);
      s.rotation.set(0, 0, 0, this.hasBoard ? 'YXZ' : 'XYZ');
      s.scale.setScalar(1);
    });
    this.crashT = -1;
    this.sit = 0;
    this.lean = this.air = this.squash = this.hold = this.grind = 0;
    this.pose = Trick.None;
    this.pivot.rotation.set(0, 0, 0);
    this.frame.rotation.y = 0;
    this.stars.visible = false;
    this.group.rotation.set(PITCH, 0, 0);
    for (let i = 0; i < NODES; i++) {
      this.rope.set([-i * SEG * 0.5, 1.4 - i * 0.05, -i * SEG * 0.8], i * 3);
    }
    this.prev.set(this.rope);
  }

  crash(pose: Pose, tumble: boolean, away: number) {
    this.crashT = 0;
    this.hold = 0;
    this.tumble = tumble;
    this.yaw = pose.heading;
    this.base.copy(this.group.position);
    if (tumble) this.vel.set(Math.sin(pose.heading) * pose.speed * 0.3, 5.2, pose.speed * 0.34);
    else this.vel.set(away * 5.4, 4.6, 2.2);
    // The skis let go and fly on their own.
    this.skis.forEach((s, i) => {
      if (this.hasBoard && i) return;
      this.scene.attach(s);
      this.debris.push({
        obj: s,
        v: new Vector3((i ? 1 : -1) * (2 + i) + away * 1.5, 6.5 + i * 1.6, tumble ? 8 + i * 2 : 1.5 - i * 4),
        spin: new Vector3(7 + i * 3, 4 - i * 9, 3),
        rest: false,
      });
    });
  }

  update(dt: number, p: Pose, wind: number, viewDir: Vector3) {
    this.time += dt;
    if (this.crashT >= 0) this.updateCrash(dt);
    else this.updateRide(dt, p, viewDir);
    this.group.updateMatrixWorld(true);
    this.updateScarf(dt, p, wind, viewDir);
  }

  private updateRide(dt: number, p: Pose, viewDir: Vector3) {
    const g = this.group;
    g.position.set(p.x, groundY(p.x, p.s) + p.alt, p.s);
    g.scale.setScalar(this.scale * (p.size ?? 1));

    const sit = p.sit ?? 0;
    const flying = p.grounded || sit > 0.6 ? 0 : 1;
    this.air = damp(this.air, flying, flying ? 7 : 14, dt);
    const lean = p.grounded ? p.heading * 0.42 + p.turnRate * 0.085 : p.heading * 0.25;
    this.lean = damp(this.lean, Math.max(-0.78, Math.min(0.78, lean)), 14, dt);
    const work = Math.min(1, Math.abs(p.turnRate) * 0.16 + Math.abs(p.heading) * 0.45);
    this.squash = damp(this.squash, 0, 7, dt);
    this.crouch = damp(this.crouch, 0.22 + work * 0.5 + Math.min(1, p.speed / 25) * 0.18, 9, dt);
    const crouch = Math.min(1.15, this.crouch * (1 - 0.35 * this.air) + this.squash + p.prep * 0.75);

    g.rotation.y = p.heading + (p.face ?? 0);
    // The snow flattens out before the edge of a cliff.
    const slope = PITCH - (lipY(p.x, p.s) - lipY(p.x, p.s - 0.5)) * 2;
    g.rotation.x = (p.grounded ? slope : PITCH) * Math.cos(p.heading) * (1 - this.air) + this.air * (0.12 - p.vy * 0.035);
    g.rotation.z = -this.lean;
    // Standing turned aside, the slope is as much to the side as ahead.
    if (p.face && p.grounded && !sit) {
      g.rotation.x = slope * Math.cos(p.face);
      g.rotation.z = slope * Math.sin(p.face);
    }

    const hipY = 0.84 - crouch * 0.3;
    const wobble = Math.sin(this.time * 9) * 0.012 * (1 - this.air);
    this.setBody(hipY + wobble, 0);

    // Upper body stays quiet: upright over the skis and facing down the hill.
    this.torso.rotation.set(
      0.18 + crouch * 0.42 - PITCH * 0.45 * (1 - this.air),
      -p.heading * 0.45,
      this.lean * 0.62,
    );
    this.head.rotation.set(-0.12 - crouch * 0.3, -p.heading * 0.25 + p.steer * 0.35, this.lean * 0.3);
    const spread = this.air;
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      const outside = Math.max(0, -s * this.lean);
      this.arms[i].rotation.set(
        -0.35 + crouch * 0.1 - spread * 0.5,
        0,
        s * (0.32 + outside * 1.1 + spread * (1.25 + 0.12 * Math.sin(this.time * 13 + i))),
      );
      const inside = s * this.lean;
      this.skis[i].position.set(s * (0.17 + spread * 0.05), this.air * 0.06, inside * 0.3);
      this.skis[i].rotation.set(-spread * 0.22, s * -0.02 - s * spread * 0.16, 0);
    }
    // On a board it is always the same way round: facing where the rail goes.
    if (p.grind && this.grind < 0.05) this.grindDir = this.hasBoard ? -this.facing : p.trickDir;
    this.grind = damp(this.grind, p.grind ? 1 : 0, p.grind ? 13 : 10, dt);
    if (this.grind > 0.01) this.balance(this.grind, p, slope);
    this.perform(dt, p, hipY);
    if (p.wobble > 0) this.stagger(p.wobble);
    if (sit > 0) this.seat(sit, p, viewDir);
    if (this.hasBoard) {
      if (!p.grind) this.facing = Math.sign(viewDir.x) || 1;
      this.stand(sit, p);
    }
  }

  /**
   * Whatever the pose, turned to stand sideways on a board. The poses are made for two skis:
   * the board goes where the middle of both would be, and the feet stay on it. sit: 1 on the
   * lift, where it hangs from the front foot and the other one is free.
   */
  private stand(sit: number, p: Pose) {
    const on = 1 - sit, [a, b] = this.skis, lerp = (from: number, to: number) => from + (to - from) * on, { facing } = this;
    const twist = facing * SIDEWAYS * on, bend = this.hips.position.y - 0.84, front = facing > 0 ? a : b;
    this.frame.rotation.y = twist;
    a.position.set(lerp(front.position.x, 0), lerp(a.position.y, (a.position.y + b.position.y) / 2), lerp(a.position.z, (a.position.z + b.position.z) / 2));
    a.rotation.set(lerp(a.rotation.x, (a.rotation.x + b.rotation.x) / 2), lerp(a.rotation.y, -twist), 0);
    for (let i = 0; i < 2; i++) {
      const l = this.legs[i], s = i ? 1 : -1;
      // The body is not quite square to the board, so neither are the feet to the body.
      l.position.x = lerp(l.position.x, a.position.x + s * STANCE * Math.abs(Math.sin(twist)));
      l.position.z = lerp(l.position.z, a.position.z - s * facing * STANCE * Math.cos(twist) + 0.02);
      l.rotation.y = lerp(l.rotation.y, 0);
      l.rotation.z = lerp(l.rotation.z, s * 0.16);
      this.arms[i].rotation.z += s * (0.34 - bend * 0.5) * on * (1 - this.hold);
    }
    // Shoulders half way round and eyes on the way down.
    const watch = 1 - 0.7 * this.hold;
    this.torso.rotation.y -= 0.42 * twist * watch;
    this.head.rotation.y -= 0.5 * twist * watch;
    this.torso.rotation.z += 0.1 * p.heading * on;
  }

  /** Across a rail: skis over it, knees bent, arms out, and the eyes on where it ends. */
  private balance(k: number, p: Pose, slope: number) {
    const lerp = (a: number, b: number) => a + (b - a) * k, t = this.time, g = this.group.rotation, d = this.grindDir;
    const across = 1.2 * k * d, sway = Math.sin(t * 7.3) * 0.09 + Math.sin(t * 4.1 + 1) * 0.07 + p.steer * 0.16;
    g.y += across;
    // Turned like this, the slope is as much to the side as ahead.
    g.x = lerp(g.x, slope * Math.cos(across));
    g.z = lerp(g.z, slope * Math.sin(across) + sway * 0.5);
    this.hips.position.y -= 0.1 * k;
    this.torso.rotation.set(lerp(this.torso.rotation.x, 0.34), lerp(this.torso.rotation.y, -0.55 * d), lerp(this.torso.rotation.z, -sway * 1.3));
    this.head.rotation.set(lerp(this.head.rotation.x, -0.1), lerp(this.head.rotation.y, -0.6 * d), 0);
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      this.legs[i].position.x = lerp(this.legs[i].position.x, s * 0.25);
      this.legs[i].rotation.z = lerp(this.legs[i].rotation.z, s * 0.16);
      this.legs[i].scale.y -= 0.1 * k;
      this.skis[i].position.x = lerp(this.skis[i].position.x, s * 0.29);
      this.arms[i].rotation.set(lerp(this.arms[i].rotation.x, -0.2), 0, lerp(this.arms[i].rotation.z, s * (1.35 + s * sway * 2.2)));
    }
  }

  /** On a chair of the lift: hands on the bar, legs and skis hanging. */
  private seat(k: number, p: Pose, viewDir: Vector3) {
    const lerp = (a: number, b: number) => a + (b - a) * k, g = this.group.rotation, t = this.time;
    g.x = lerp(g.x, p.tip ?? 0);
    g.z = lerp(g.z, 0);
    this.hips.position.y = lerp(this.hips.position.y, SEAT);
    this.torso.rotation.set(lerp(this.torso.rotation.x, -0.1), lerp(this.torso.rotation.y, 0), lerp(this.torso.rotation.z, 0));
    // Looks around, mostly towards whoever is watching.
    const watcher = Math.max(-0.95, Math.min(0.95, wrap(Math.atan2(viewDir.x, viewDir.z) - g.y))) * (0.62 + 0.38 * Math.sin(t * 0.8));
    this.head.rotation.set(lerp(this.head.rotation.x, 0.04), lerp(this.head.rotation.y, watcher + p.steer * 0.35), 0);
    for (let i = 0; i < 2; i++) {
      // The swing of the chair goes on in the legs, and each one dangles a little by itself.
      const s = i ? 1 : -1, kick = 0.1 * Math.sin(t * 2.3 + i * 2.2) - (p.tip ?? 0) * 0.8;
      const leg = this.legs[i], ski = this.skis[i];
      leg.position.set(lerp(leg.position.x, s * 0.16), lerp(leg.position.y, 0.19), lerp(leg.position.z, 0.46 + kick * 0.7));
      leg.rotation.x = lerp(leg.rotation.x, -0.58 - kick);
      leg.scale.y = lerp(leg.scale.y, 0.78);
      ski.position.set(lerp(ski.position.x, s * 0.16), lerp(ski.position.y, 0.02), lerp(ski.position.z, 0.5 + kick * 0.8));
      ski.rotation.set(lerp(ski.rotation.x, 0.16 - kick * 0.8), lerp(ski.rotation.y, s * 0.05), 0);
      this.arms[i].rotation.set(lerp(this.arms[i].rotation.x, -0.82), 0, lerp(this.arms[i].rotation.z, s * 0.1));
    }
  }

  /** Lays the current trick over the riding pose. */
  private perform(dt: number, p: Pose, hipY: number) {
    const r = this.pivot.rotation;
    const on = p.trick >= 0;
    if (on) {
      this.pose = p.trick;
      this.poseDir = p.trickDir;
      const turn = snap(p.trickP) * TAU;
      const bell = Math.sin(Math.min(1, p.trickP) * Math.PI);
      r.set(0, 0, 0);
      if (this.pose === Trick.Spin) { r.y = turn * p.trickDir; r.z = -0.22 * bell * p.trickDir; }
      else if (this.pose === Trick.Back) r.x = -turn;
      else if (this.pose === Trick.Front) r.x = turn;
      else if (this.pose === Trick.Tornado) { r.y = turn * 2 * p.trickDir; r.z = -1.25 * bell * p.trickDir; }
      else if (this.pose === Trick.Grab) { r.z = 0.34 * bell * p.trickDir; r.y = -0.7 * bell * p.trickDir; r.x = -0.3 * bell; }
      else r.x = -0.18 * bell;
      // Snap into the pose, hold it, and open up in time to land.
      this.hold = Math.min(1, p.trickP / 0.2) * Math.min(1, Math.max(0, (1.02 - p.trickP) / 0.26));
    } else {
      this.settle(dt);
      this.hold = damp(this.hold, 0, 16, dt);
    }
    const k = this.hold;
    if (k < 0.01) return;
    const lerp = (a: number, b: number) => a + (b - a) * k;
    const d = this.poseDir;
    const tuck = this.pose === Trick.Front ? 1 : this.pose === Trick.Grab ? 1.2 : this.pose === Trick.Spin ? 0.3 : 0;

    if (this.pose === Trick.Eagle) {
      // Star shape: legs and arms wide open.
      this.hips.position.y = lerp(hipY, 0.92);
      this.torso.rotation.set(lerp(this.torso.rotation.x, -0.16), 0, 0);
      for (let i = 0; i < 2; i++) {
        const s = i ? 1 : -1;
        this.legs[i].position.set(lerp(s * 0.165, s * 0.6), lerp(0.16, 0.3), 0);
        this.legs[i].rotation.z = lerp(0, s * 0.72);
        this.skis[i].position.set(lerp(s * 0.2, s * 0.68), lerp(0.06, 0.2), 0);
        this.skis[i].rotation.set(-0.15 * k, s * 0.55 * k, s * 0.35 * k);
        this.arms[i].rotation.set(lerp(-0.6, 0), 0, lerp(s * 1.5, s * 2.25));
      }
      return;
    }

    // Knees up for the tucked ones, long and arched for the back flip and the tornado.
    const lift = 0.36 * tuck;
    this.hips.position.y = lerp(hipY, 0.86 - 0.06 * tuck);
    const bend = this.pose === Trick.Back ? -0.42 : this.pose === Trick.Tornado ? -0.1 : this.pose === Trick.Grab ? 0.42 : 0.25 + 0.55 * tuck;
    this.torso.rotation.x = lerp(this.torso.rotation.x, bend);
    this.head.rotation.x = lerp(this.head.rotation.x, this.pose === Trick.Back ? -0.4 : 0.1);
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      const near = s === d; // the side that reaches for the ski
      const cross = this.pose === Trick.Grab ? s * -0.5 : 0;
      this.skis[i].position.set(lerp(s * 0.2, s * 0.13), lerp(0.06, 0.02 + lift), lerp(0, 0.16 * tuck));
      this.skis[i].rotation.set(lerp(-0.2, this.pose === Trick.Grab ? -0.5 : -0.05), lerp(-s * 0.16, cross), 0);
      this.legs[i].position.set(s * 0.165, lerp(0.16, 0.16 + lift), lerp(0, 0.16 * tuck));
      this.legs[i].rotation.x = -0.32 * tuck * k;
      this.legs[i].scale.y = lerp(hipY - 0.12, 0.72 - lift);
      const arm = this.arms[i].rotation;
      if (this.pose === Trick.Grab) arm.set(lerp(arm.x, near ? -0.55 : -0.2), 0, lerp(arm.z, near ? s * -0.1 : s * 2.5));
      else if (this.pose === Trick.Spin) arm.set(lerp(arm.x, -1), 0, lerp(arm.z, s * -0.25));
      else if (this.pose === Trick.Front) arm.set(lerp(arm.x, -0.9), 0, lerp(arm.z, s * 0.1));
      else arm.set(lerp(arm.x, -0.1), 0, lerp(arm.z, s * 1.55));
    }
  }

  /** Whatever rotation is left over unwinds the short way. */
  private settle(dt: number) {
    const r = this.pivot.rotation;
    r.set(damp(wrap(r.x), 0, 15, dt), damp(wrap(r.y), 0, 11, dt), damp(wrap(r.z), 0, 13, dt));
  }

  /** Fighting for balance after a bad landing. */
  private stagger(amount: number) {
    const t = this.time;
    this.torso.rotation.z += Math.sin(t * 17) * 0.55 * amount;
    this.torso.rotation.x += (0.25 + Math.sin(t * 11) * 0.3) * amount;
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      this.arms[i].rotation.set(Math.sin(t * 21 + i * 2.4) * 1.3 * amount, 0, s * (0.5 + 1.5 * amount + 0.5 * Math.sin(t * 19 + i * 3) * amount));
      this.skis[i].rotation.y -= s * 0.28 * amount;
    }
  }

  /** hipY and how far the legs are folded forward (1 when sitting). */
  private setBody(hipY: number, sit: number) {
    this.hips.position.y = hipY;
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      const l = this.legs[i];
      if (sit > 0) {
        l.position.set(s * (0.15 + 0.16 * sit), 0.18, 0.62 * sit);
        l.rotation.set(-1.35 * sit, s * 0.25 * sit, 0);
        l.scale.set(1, 0.7, 1);
      } else {
        l.position.set(s * 0.165, 0.16, 0);
        l.rotation.set(0, 0, 0);
        l.scale.set(1, hipY - 0.12, 1);
      }
    }
  }

  land(hard = true) {
    this.squash = hard ? 0.8 : 0.42;
  }

  private updateCrash(dt: number) {
    this.crashT += dt;
    const g = this.group;
    this.settle(dt);
    this.frame.rotation.y = damp(this.frame.rotation.y, 0, 7, dt);
    this.vel.y -= 17 * dt;
    this.base.addScaledVector(this.vel, dt);
    const floor = groundY(this.base.x, this.base.z);
    if (this.base.y < floor) {
      this.base.y = floor;
      if (this.vel.y < -3) this.onThud?.(Math.min(1, -this.vel.y / 9));
      this.vel.y = this.vel.y < -4 ? -this.vel.y * 0.32 : 0;
      this.vel.x *= 0.55;
      this.vel.z *= 0.55;
    }
    g.position.copy(this.base);

    const t = Math.min(1, this.crashT / (this.tumble ? 0.95 : 0.7));
    const ease = 1 - (1 - t) * (1 - t);
    this.sit = damp(this.sit, 1, 6, dt);
    // Tumbling goes head over heels once; hitting something tall sits you down.
    g.rotation.x = this.tumble ? ease * Math.PI * 2 + PITCH * 0.4 * ease : -Math.sin(t * Math.PI) * 0.9 + PITCH * 0.4;
    g.rotation.y = damp(g.rotation.y, this.yaw * 0.3 + 0.25, 3, dt);
    g.rotation.z = damp(g.rotation.z, 0, 5, dt);
    this.setBody(0.84 - this.sit * 0.66, Math.max(0.01, this.sit));
    const settled = Math.max(0, Math.min(1, (this.crashT - 0.9) * 2));
    const flail = 1 - settled;
    this.torso.rotation.set(-0.12 * this.sit, 0, Math.sin(this.time * 2.2) * 0.07 * settled);
    this.head.rotation.set(0.12 * settled, 0, Math.sin(this.time * 2.2 + 0.6) * 0.16 * settled);
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      this.arms[i].rotation.set(-0.5 * settled, 0, s * (0.55 + flail * (1.3 + Math.sin(this.time * 22 + i * 2) * 0.5)));
    }

    for (const d of this.debris) {
      if (d.rest) continue;
      d.v.y -= 17 * dt;
      d.obj.position.addScaledVector(d.v, dt);
      d.obj.rotation.x += d.spin.x * dt;
      d.obj.rotation.y += d.spin.y * dt;
      d.obj.rotation.z += d.spin.z * dt;
      const f = groundY(d.obj.position.x, d.obj.position.z);
      if (d.obj.position.y < f + 0.06 && d.v.y < 0) {
        d.obj.position.y = f + 0.06;
        d.rest = true;
        d.obj.rotation.set(PITCH, d.obj.rotation.y % 6.283, 0);
        this.onThud?.(0.15);
      }
    }

    this.stars.visible = this.crashT > 0.75;
    if (this.stars.visible) {
      this.head.getWorldPosition(this.stars.position);
      this.stars.position.y += 0.95 * SCALE;
      this.stars.rotation.y = this.time * 3.2;
      this.stars.scale.setScalar(Math.min(1, (this.crashT - 0.75) * 4));
    }
  }

  private updateScarf(dt: number, p: Pose, wind: number, viewDir: Vector3) {
    const r = this.rope, q = this.prev;
    const base = this.group.position;
    tmp.set(0, 0.8, -0.17);
    this.torso.localToWorld(tmp).sub(base);
    const ax = tmp.x, ay = tmp.y, az = tmp.z;

    const still = this.crashT >= 0;
    const speed = still ? 0 : p.speed;
    const vx = Math.sin(p.heading) * speed, vz = Math.cos(p.heading) * speed;
    const shift = still ? 0 : (base.x - this.lastX) * 0.35;
    this.lastX = base.x;
    this.ropeAcc = Math.min(this.ropeAcc + dt, 0.05);
    const h = 1 / 90;
    const flutter = 5 + speed * 1.5 + wind * 3;
    let first = true;
    while (this.ropeAcc >= h) {
      this.ropeAcc -= h;
      for (let i = 1; i < NODES; i++) {
        const o = i * 3;
        const wave = this.time * (7 + speed * 0.35) - i * 0.85;
        const fx = -vx * 2.4 - wind * 9 + Math.sin(wave) * flutter;
        const fy = -9 + vz * SLOPE * 2.4 + speed * 0.42 + Math.cos(wave * 0.83 + 1) * flutter * 0.7 + wind * 2;
        const fz = -vz * 2.4 - wind * 3 + Math.sin(wave * 0.6) * flutter * 0.3;
        for (let k = 0; k < 3; k++) {
          const c = r[o + k];
          const f = k === 0 ? fx : k === 1 ? fy : fz;
          let next = c + (c - q[o + k]) * 0.93 + f * h * h;
          if (k === 0 && first) next -= shift;
          q[o + k] = k === 0 && first ? c - shift : c;
          r[o + k] = next;
        }
      }
      first = false;
      r[0] = ax; r[1] = ay; r[2] = az;
      for (let it = 0; it < 4; it++) {
        for (let i = 1; i < NODES; i++) {
          const a = i * 3 - 3, b = i * 3;
          const dx = r[b] - r[a], dy = r[b + 1] - r[a + 1], dz = r[b + 2] - r[a + 2];
          const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-4;
          const k = (len - SEG) / len;
          const wa = i === 1 ? 0 : 0.5, wb = i === 1 ? 1 : 0.5;
          r[a] += dx * k * wa; r[a + 1] += dy * k * wa; r[a + 2] += dz * k * wa;
          r[b] -= dx * k * wb; r[b + 1] -= dy * k * wb; r[b + 2] -= dz * k * wb;
        }
      }
      // Do not sink into the snow
      for (let i = 1; i < NODES; i++) {
        const o = i * 3;
        const f = groundY(base.x + r[o], base.z + r[o + 2]) + 0.08 - base.y;
        if (r[o + 1] < f) r[o + 1] = f;
      }
    }
    r[0] = ax; r[1] = ay; r[2] = az;

    const out = this.scarfPos.array as Float32Array;
    for (let i = 0; i < NODES; i++) {
      const o = i * 3, a = Math.max(0, i - 1) * 3, b = Math.min(NODES - 1, i + 1) * 3;
      seg.set(r[b] - r[a], r[b + 1] - r[a + 1], r[b + 2] - r[a + 2]);
      side.crossVectors(seg, viewDir).normalize().multiplyScalar(this.look.scarf?.isFurry ? TAIL[i] : 0.1 + i * 0.008);
      const v = i * 6;
      out[v] = r[o] + side.x; out[v + 1] = r[o + 1] + side.y; out[v + 2] = r[o + 2] + side.z;
      out[v + 3] = r[o] - side.x; out[v + 4] = r[o + 1] - side.y; out[v + 5] = r[o + 2] - side.z;
    }
    this.scarfPos.needsUpdate = true;
    this.scarfMesh.position.copy(base);
  }
}
