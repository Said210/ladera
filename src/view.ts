import {
  BufferAttribute, BufferGeometry, CanvasTexture, Color, CustomBlending, DoubleSide, DynamicDrawUsage, Group, HalfFloatType, IcosahedronGeometry, InstancedBufferAttribute, InstancedMesh,
  Matrix4, Mesh, NotEqualStencilFunc, Object3D, LinearFilter, OneFactor, OneMinusSrcAlphaFactor, OrthographicCamera, PlaneGeometry, Points,
  Quaternion, ReplaceStencilOp, Scene, ShaderMaterial, SrcAlphaFactor, Vector2, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget, ZeroFactor,
  type ShaderMaterialParameters,
} from 'three';
import {
  ARCH_EVERY, BEND, FLAG_OFF, FLAG_ROW, HALF_WIDTH, KIND_COUNT, Kind, POOL, SIGN_EVERY, SLOPE,
  centerSlope, centerX, groundY, hasFlag, isLine, knot, lineAt, lipY, moverAt, mulberry, nextCliff, type Cliff, type Ent,
} from './sim';
import { Builder, LOOKS, OBSTACLES, PIECES, archPost, arrow, cabin, fence, flag, person, pine, shadeOf, signPost, stand } from './models';
import { blankPalette, samplePalette } from './palette';
import { Lift } from './lift';
import { portrait } from './portrait';
import { Skier, type Pose } from './skier';
import { dotsMap, iceMap, snowMap } from './textures';
import * as glsl from './shaders';

const CELL = 1.5;
const DECOR_ROW = FLAG_ROW;
const ARROWS = 11, ARROW_GAP = 3;
const DECOR_ROWS = 56;
const DECOR_BEHIND = 36;
const CROWD = 96;
const SIGNS = 3; // the last one is the player's own best
const ARCH_HALF = FLAG_OFF + 1.05;
/**
 * The villages, halfway between the arches: houses with a yard on both sides. By the
 * finish line of a race there is one more. side 1 is away from the camera.
 */
const VILLAGE_FIRST = 250, VILLAGE_EVERY = 500;
const HOUSES: { side: number; at: number; back: number; size: number; turn: number; look: number }[] = [
  { side: 1, at: -13, back: 5.6, size: 0.95, turn: 0.5, look: 0 },
  { side: 1, at: -4, back: 7.4, size: 1.12, turn: 0.25, look: 1 },
  { side: 1, at: 5.5, back: 5.4, size: 0.9, turn: 0.6, look: 0 },
  { side: 1, at: 14.5, back: 7, size: 1.02, turn: 0.3, look: 1 },
  { side: -1, at: -8.5, back: 7.4, size: 0.86, turn: 0.5, look: 1 },
  { side: -1, at: 9, back: 7.8, size: 0.92, turn: 0.3, look: 0 },
];
const YARDS = HOUSES.length * 4;
const RUSH_LINES = 34;
const TRAIL = 120;
const TRAIL_STEP = 0.32;
const PUFFS = 340;
const SPARKS = 48;
const SMOKE = 40;
const POWDER = 96;
const WRECKS = 4; // snowmen in pieces at the same time
const FLAKES = 420;
const BOX = new Vector3(46, 26, 56);
const AIR_SCALE = 0.25; // of the resolution of the screen: light in the air has no fine detail
const UP = new Vector3(0, 1, 0);

const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));
const smooth = (t: number) => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c); };

/** Camera framing. ax/ay: where the skier sits on screen, from -1 to 1. */
interface Layout { tall: boolean; yaw: number; pitch: number; ax: number; ay: number; minW: number; slots: number; gridX: number; gridZ: [number, number] }
const PORTRAIT: Layout = { tall: true, yaw: 0.37, pitch: 0.61, ax: 0.2, ay: 0.2, minW: 17.5, slots: 5, gridX: 24, gridZ: [-24, 46] };
const LANDSCAPE: Layout = { tall: false, yaw: -0.98, pitch: 0.52, ax: -0.4, ay: 0.16, minW: 0, slots: 9, gridX: 36, gridZ: [-36, 48] };
// On a shared screen: turned so that the piste runs from corner to corner of a wide picture,
// and looking further down on it, so that trees hide little of what everybody must see.
const GROUP: Layout = { tall: false, yaw: -1.02, pitch: 0.64, ax: 0, ay: 0, minW: 0, slots: 9, gridX: 46, gridZ: [-44, 48] };
/** The hill behind the start keeps its shape until it is this far away, well out of the picture. */
const HILL_GONE = 90;
const PINE_H = 3.1;
const ZONE_FLAGS = 8; // on each side of the way over a cliff

/** What a shared picture has to show. */
export interface Frame {
  /** Points that have to be in it: x, height over the snow, metres down. */
  points: number[];
  /** Where the middle of the group is, how far the first one has got, and how fast it goes. */
  at: number; front: number; speed: number;
  /** Room to leave free on each side, as a share of the picture. */
  left: number; right: number; top: number; bottom: number;
  /** Everybody who must not be hidden behind a tree. */
  poses: Pose[];
}

/** lift: close to whoever comes on a chair. */
/** dress: close up, to try clothes on. */
export type Shot = 'home' | 'lift' | 'run' | 'crash' | 'over' | 'dress';
/** Metres from the top to the bottom of the picture in a close-up, on a tall screen and on a wide one. */
const DRESS_TALL = 6.4, DRESS_WIDE = 4.2;

/** Hands the graphics chip the first ones only, not the whole buffer. */
const send = (matrices: InstancedBufferAttribute, count: number) => {
  matrices.clearUpdateRanges();
  matrices.addUpdateRange(0, count * 16);
  matrices.needsUpdate = true;
};

/** The edges of the picture, to tell what falls inside. */
interface Sight { sees(x: number, y: number, z: number, reach: number, height: number): boolean }

/** Many of the same thing. Only those in the picture are sent to be drawn. */
class Herd {
  readonly mesh: InstancedMesh;
  readonly shadow: InstancedMesh | null = null;
  /** Where all of them are, seen or not. */
  readonly all: Float32Array;
  total = 0;
  isChanged = true;
  private shown = -1;
  private reach = 0;
  private height = 0;
  constructor(scene: Scene, geo: BufferGeometry, mat: ShaderMaterial, shadowMat: ShaderMaterial | null, cap: number) {
    this.all = new Float32Array(cap * 16);
    this.mesh = new InstancedMesh(geo, mat, cap);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.renderOrder = 3;
    if (shadowMat) {
      this.shadow = new InstancedMesh(shadeOf(geo), shadowMat, cap);
      this.shadow.instanceMatrix = this.mesh.instanceMatrix;
      this.shadow.renderOrder = 2;
    }
    for (const m of [this.mesh, this.shadow]) {
      if (!m) continue;
      m.frustumCulled = false;
      m.count = 0;
      scene.add(m);
    }
    const p = geo.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      this.reach = Math.max(this.reach, Math.hypot(p.getX(i), p.getY(i), p.getZ(i)));
      this.height = Math.max(this.height, p.getY(i));
    }
  }
  show(sight: Sight) {
    const { all, mesh } = this, out = mesh.instanceMatrix.array as Float32Array;
    let n = 0, mark = 0;
    for (let i = 0; i < this.total; i++) {
      const o = i * 16, wide = Math.hypot(all[o], all[o + 1], all[o + 2]);
      if (wide < 0.01) continue; // a gap in the forest
      const size = Math.max(wide, all[o + 5]);
      if (!sight.sees(all[o + 12], all[o + 13], all[o + 14], this.reach * size, this.height * size)) continue;
      for (let k = 0, to = n * 16; k < 16; k++) out[to + k] = all[o + k];
      mark = (mark * 31 + i + 1) | 0;
      n++;
    }
    mark = (mark * 31 + n) | 0;
    if (n && (this.isChanged || mark !== this.shown)) send(mesh.instanceMatrix, n);
    this.isChanged = false;
    this.shown = mark;
    mesh.count = n;
    if (this.shadow) this.shadow.count = n;
  }
}

/** Obstacles: they come and go, so the live ones are kept together at the front. */
class Pack extends Herd {
  private owner: Int16Array;
  private index = new Int16Array(POOL).fill(-1);
  constructor(scene: Scene, geo: BufferGeometry, mat: ShaderMaterial, shadowMat: ShaderMaterial | null, cap: number) {
    super(scene, geo, mat, shadowMat, cap);
    this.owner = new Int16Array(cap);
  }
  add(slot: number, m: Matrix4) {
    const i = this.total;
    if (i >= this.owner.length) return;
    this.owner[i] = slot;
    this.index[slot] = i;
    this.total++;
    this.move(slot, m);
  }
  move(slot: number, m: Matrix4) {
    const i = this.index[slot];
    if (i < 0) return;
    m.toArray(this.all, i * 16);
    this.isChanged = true;
  }
  /** 0..1: how much this one lets through of what is behind it. */
  ghost(slot: number, amount: number) {
    const i = this.index[slot];
    if (i < 0) return;
    this.all[i * 16 + 3] = amount;
    this.isChanged = true;
  }
  remove(slot: number) {
    const i = this.index[slot];
    if (i < 0) return;
    const last = --this.total;
    if (i !== last) {
      this.all.copyWithin(i * 16, last * 16, last * 16 + 16);
      this.owner[i] = this.owner[last];
      this.index[this.owner[i]] = i;
    }
    this.index[slot] = -1;
    this.isChanged = true;
  }
}

/** Flat panel with text painted on a canvas, redrawn only when it is moved far ahead. */
class Panel {
  readonly mesh: Mesh;
  private ctx: CanvasRenderingContext2D;
  private map: CanvasTexture;
  private shown = '';
  constructor(w: number, h: number, private px: number, uniforms: object, vertexShader: string, fragmentShader: string) {
    const canvas = document.createElement('canvas');
    canvas.width = px;
    canvas.height = Math.round((px * h) / w);
    this.ctx = canvas.getContext('2d')!;
    this.map = new CanvasTexture(canvas);
    this.map.anisotropy = 4;
    const geo = new PlaneGeometry(w, h);
    const n = geo.getAttribute('position').count;
    geo.setAttribute('aCol', new BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 === 3 ? 0.72 : 1)), 4));
    this.mesh = new Mesh(geo, new ShaderMaterial({
      vertexShader, fragmentShader, defines: { MAP: 1 }, uniforms: { ...uniforms, uMap: { value: this.map } }, side: DoubleSide,
    }));
    this.mesh.renderOrder = 3;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }
  write(text: string, back: string, ink: string, times = 1) {
    const key = text + back + document.fonts?.status;
    if (this.shown === key) return;
    this.shown = key;
    const { ctx, px } = this, h = ctx.canvas.height;
    ctx.fillStyle = back || '#ffffff';
    ctx.fillRect(0, 0, px, h);
    if (!back) {
      // No background colour: the chequered cloth of a finish line, with room for the text.
      const cell = h / 4;
      ctx.fillStyle = ink;
      for (let i = 0; i * cell < px; i++) {
        if (Math.abs((i + 0.5) * cell - px / 2) < px * 0.2) continue;
        for (let j = i % 2; j < 4; j += 2) ctx.fillRect(i * cell, j * cell, cell + 0.5, cell + 0.5);
      }
    }
    ctx.fillStyle = ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let size = h * 0.8;
    ctx.font = `600 ${size}px Jost, sans-serif`;
    const room = (px / times) * 0.9;
    const width = ctx.measureText(text).width;
    if (width > room) ctx.font = `600 ${(size *= room / width)}px Jost, sans-serif`;
    for (let i = 0; i < times; i++) ctx.fillText(text, (px * (i + 0.5)) / times, h * 0.53);
    this.map.needsUpdate = true;
  }
}

/** Pooled snow puffs and sparks. */
class Particles {
  private mesh: InstancedMesh;
  private data: Float32Array; // x y z vx vy vz size life maxLife
  private next = 0;
  constructor(scene: Scene, geo: BufferGeometry, mat: ShaderMaterial, private cap: number, private gravity: number) {
    this.mesh = new InstancedMesh(geo, mat, cap);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.count = 0;
    this.data = new Float32Array(cap * 9);
    scene.add(this.mesh);
  }
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number) {
    const d = this.data, o = this.next * 9;
    this.next = (this.next + 1) % this.cap;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = vx; d[o + 4] = vy; d[o + 5] = vz;
    d[o + 6] = size; d[o + 7] = d[o + 8] = life;
  }
  clear() { this.data.fill(0); }
  update(dt: number) {
    const d = this.data, m = this.mesh.instanceMatrix.array as Float32Array;
    let n = 0;
    const drag = Math.exp(-2.2 * dt);
    for (let i = 0; i < this.cap; i++) {
      const o = i * 9;
      if (d[o + 7] <= 0) continue;
      d[o + 7] -= dt;
      if (d[o + 7] <= 0) continue;
      d[o + 4] -= this.gravity * dt;
      d[o + 3] *= drag; d[o + 5] *= drag;
      d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt;
      const age = 1 - d[o + 7] / d[o + 8];
      const size = d[o + 6] * (age < 0.15 ? age / 0.15 : 1 - (age - 0.15) / 0.85);
      const k = n * 16;
      m[k] = m[k + 5] = m[k + 10] = size;
      m[k + 15] = 1;
      m[k + 12] = d[o]; m[k + 13] = d[o + 1]; m[k + 14] = d[o + 2];
      n++;
    }
    if (n) send(this.mesh.instanceMatrix, n);
    this.mesh.count = n;
  }
}

/** Hat, scarf, carrot and arms of the snowmen that were run over. */
class Wrecks {
  private meshes: InstancedMesh[];
  private bits: { mesh: number; at: Vector3; v: Vector3; axis: Vector3; angle: number; spin: number; life: number }[] = [];
  private m = new Matrix4();
  private q = new Quaternion();
  private sc = new Vector3();
  private seen = false;
  constructor(scene: Scene, mat: ShaderMaterial, shadow: ShaderMaterial) {
    this.meshes = PIECES.map((make, i) => {
      const cap = WRECKS * (i === 3 ? 2 : 1), geo = make();
      const mesh = new InstancedMesh(geo, mat, cap), shade = new InstancedMesh(shadeOf(geo), shadow, cap);
      shade.instanceMatrix = mesh.instanceMatrix;
      mesh.renderOrder = 3;
      shade.renderOrder = 2;
      mesh.frustumCulled = shade.frustumCulled = false;
      mesh.count = shade.count = 0;
      mesh.userData.shade = shade;
      scene.add(mesh, shade);
      return mesh;
    });
  }
  clear() { this.bits.length = 0; }
  add(x: number, y: number, z: number, speed: number, heading: number, force: number) {
    if (this.bits.length > (WRECKS - 1) * 5) this.bits.splice(0, 5);
    [[0, 2.25], [1, 1.6], [2, 1.85], [3, 1.6], [3, 1.6]].forEach(([mesh, up], i) => {
      const a = (i / 5) * 6.28 + Math.random(), out = (1.2 + Math.random() * 1.8) * force, along = speed * (0.6 + Math.random() * 0.45);
      this.bits.push({
        mesh, angle: 0, spin: (4 + Math.random() * 9) * (Math.random() < 0.5 ? -1 : 1) * force, life: 1.9 + Math.random() * 0.5,
        at: new Vector3(x + (i > 2 ? (i - 3.5) * 1.4 : 0), y + up, z),
        v: new Vector3(Math.sin(heading) * along + Math.cos(a) * out, (mesh ? 3 : 6) + Math.random() * 2.5 * force, Math.cos(heading) * along + Math.sin(a) * out),
        axis: new Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
      });
    });
  }
  update(dt: number) {
    if (!this.bits.length && !this.seen) return;
    this.bits = this.bits.filter((b) => (b.life -= dt) > 0);
    this.seen = this.bits.length > 0;
    for (const mesh of this.meshes) mesh.count = 0;
    for (const b of this.bits) {
      b.v.y -= 13 * dt;
      b.at.addScaledVector(b.v, dt);
      b.angle += b.spin * dt;
      const floor = groundY(b.at.x, b.at.z) + 0.12;
      if (b.at.y < floor) {
        // Snow swallows most of a bounce.
        b.at.y = floor;
        b.v.set(b.v.x * 0.45, Math.abs(b.v.y) > 2 ? -b.v.y * 0.28 : 0, b.v.z * 0.45);
        b.spin *= 0.3;
      }
      const mesh = this.meshes[b.mesh];
      this.q.setFromAxisAngle(b.axis, b.angle);
      this.m.compose(b.at, this.q, this.sc.setScalar(1.1 * Math.min(1, b.life / 0.35)));
      this.m.toArray(mesh.instanceMatrix.array, mesh.count++ * 16);
    }
    for (const mesh of this.meshes) {
      (mesh.userData.shade as InstancedMesh).count = mesh.count;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
}

/** The two lines the skis leave, or the two edges of a board: ribbons in one ring buffer. */
class Tracks {
  readonly mesh: Mesh;
  private data = new Float32Array(TRAIL * 16);
  private attr: BufferAttribute;
  private head = 0;
  private lastS = -99;
  constructor(scene: Object3D, mat: ShaderMaterial) {
    const g = new BufferGeometry();
    this.attr = new BufferAttribute(this.data, 4);
    this.attr.setUsage(DynamicDrawUsage);
    g.setAttribute('aTrail', this.attr);
    g.setAttribute('position', new BufferAttribute(new Float32Array(TRAIL * 12), 3));
    const idx: number[] = [];
    for (let i = 0; i < TRAIL; i++) {
      const j = (i + 1) % TRAIL;
      for (const k of [0, 2]) idx.push(i * 4 + k, i * 4 + k + 1, j * 4 + k, i * 4 + k + 1, j * 4 + k + 1, j * 4 + k);
    }
    g.setIndex(idx);
    this.mesh = new Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  clear() {
    this.data.fill(0);
    this.head = 0;
    this.lastS = -99;
    this.attr.needsUpdate = true;
  }

  update(p: Pose, powder: boolean, isOnBoard: boolean) {
    const d = this.data, ahead = p.s - this.lastS;
    // Got up somewhere else: two unseen points in between, so no line joins both places.
    const jumped = Math.abs(ahead) > 2.5;
    if (jumped) for (let k = 0; k < 4; k++) d[(this.head * 4 + k) * 4 + 2] = 0;
    if (jumped || ahead > TRAIL_STEP) {
      this.lastS = p.s;
      this.head = (this.head + 1) % TRAIL;
    }
    const cos = Math.cos(p.heading), sin = Math.sin(p.heading);
    const skid = Math.min(1, Math.abs(p.turnRate) * 0.16 + Math.abs(p.heading) * 0.5);
    const w = 0.07 + skid * 0.12 + (powder ? 0.08 : 0);
    const a = !jumped && p.grounded && p.alt < 0.25 ? 0.75 + skid * 0.25 : 0;
    const write = (i: number, alpha: number) => {
      for (let k = 0; k < 2; k++) {
        const c = (k ? 1 : -1) * (isOnBoard ? 0.09 : 0.2);
        for (let e = 0; e < 2; e++) {
          const o = (i * 4 + k * 2 + e) * 4, off = c + (e ? w : -w);
          d[o] = p.x + cos * off;
          d[o + 1] = p.s - sin * off;
          d[o + 2] = alpha;
          d[o + 3] = skid;
        }
      }
    };
    write(this.head, a);
    // The slot after the head hides the seam of the ring.
    write((this.head + 1) % TRAIL, 0);
    const o = ((this.head + 2) % TRAIL) * 16;
    for (let k = 0; k < 4; k++) d[o + k * 4 + 2] = 0;
    this.attr.needsUpdate = true;
  }
}

/** Another skier on the piste. */
export interface Actor {
  /** Holds everything it is made of, so it can be hidden at once. */
  group: Group;
  skier: Skier;
  tracks: Tracks;
  /** 0: solid, 1: gone. */
  fade: { value: number };
}

export class View {
  readonly renderer: WebGLRenderer;
  readonly palette = blankPalette();
  readonly skier: Skier;
  stage = 0;
  /** Set while a ramp jump has a trick going: the camera leans in slightly. */
  bigAir = false;
  mist = 0.85;
  /** 0..1, the push of a trick just landed. */
  rush = 0;
  /** What the skier ran into: it stays put while other moving things roll on. */
  hit: Ent | null = null;
  reducedMotion = false;

  private scene = new Scene();
  private camera = new OrthographicCamera(-1, 1, 1, -1, 1, 320);
  private layout = PORTRAIT;
  /** Set while several skiers share this screen. */
  private frame: Frame | null = null;
  private frameH = 0;
  private isThin = false;
  private isSnowing = true;
  private snowCut = 0; // 0: all of it, 1: half, 2: none
  private pines = new Set<Ent>();
  private low = new Set<Ent>();
  private ghosts = new Float32Array(POOL);
  private cliff: Cliff | null = null;
  private width = 1;
  private height = 1;
  private speed = 0;
  private zoom = 0.6;
  private full = 30; // metres from top to bottom of the picture without any zoom
  private anchorY = 0;
  private anchorX = 0;
  private shot: Shot = 'home';
  private focus = new Vector3();
  /** Towards the camera. */
  readonly viewDir = new Vector3();
  private time = 0;
  private shake = 0;
  private punch = 0;
  private closeUp = 0;
  private push = 0;
  private joy = 0;
  private coast = 0;
  private coastSpeed = 0;
  private movers = new Set<Ent>();
  private spot = { x: 0, s: 0 };
  private lastFlag = 0;
  private flagCount: number[] = [];
  private laneYaw = 0;
  private lean = 0;
  private hug = 1;
  private follow = 1;
  private brush = 0;
  private best = 0;
  /** 1: the sky shows over the hill. 0: the top of the picture dissolves into mist. */
  private ridge = 1;
  /**
   * The hill ends in a ridge with sky above. It belongs to a place and stays there: it does not
   * follow the camera, or the snow would change shape on the way down.
   */
  private hill = { isOn: true, x: 0, z: 0, yaw: 0 };
  /** On the end screen it takes the place of the slope behind a cloud. 0 to 1: it comes, 1 to 2: it goes. */
  private cloud = 2;
  private backdrop: Mesh[] = [];

  private u = {
    uTime: { value: 0 },
    uFocus: { value: this.focus },
    uAway: { value: new Vector2() },
    uHill: { value: new Vector2() },
    uBend: { value: new Vector4() },
    uBanks: { value: new Vector2() },
    uCliff: { value: new Vector4(-1e4, 0, 0, 0) },
    uZone: { value: new Vector4() },
    uDot: { value: 1 },
    uShake: { value: new Vector4(0, 0, -9, 0) },
    uScreenH: { value: 1 },
    uGrid: { value: new Vector4(CELL, 0, 0, 0) },
    uSunDir: { value: new Vector3(0, 1, 0) },
    uView: { value: new Vector3() },
    uDisc: { value: new Vector3() },
    uScroll: { value: 0 },
    uNight: { value: 0 },
    uLamp: { value: new Vector3() },
    uFlow: { value: new Vector3() },
    uDrift: { value: new Vector3() },
    uBox: { value: BOX },
    uRidge: { value: 1 },
    uMist: { value: this.palette.mist },
    uMistBand: { value: new Vector2(0.8, 0) },
    uCloud: { value: new Vector3(0, 1, 0) },
    uPx: { value: 1 },
    uBrush: { value: [new Vector4(0, 0, -9, 0), new Vector4(0, 0, -9, 0)] },
    uJoy: { value: new Vector2(0, 1) },
    uBest: { value: 0 },
    uGoal: { value: 0 },
    uRush: { value: 0 },
    uKnots: { value: new Float32Array(glsl.KNOTS) },
    uKnotAt: { value: 0 },
    uSkyTop: { value: this.palette.skyTop },
    uSkyLow: { value: this.palette.skyLow },
    uSunCol: { value: this.palette.sun },
    uMtnFar: { value: this.palette.mtnFar },
    uMtnNear: { value: this.palette.mtnNear },
    uSnowLit: { value: this.palette.snowLit },
    uSnowMap: { value: snowMap() },
    uIceMap: { value: iceMap() },
    uDots: { value: dotsMap() },
    uEye: { value: this.viewDir },
    uShafts: { value: 0 },
    uPane: { value: new Vector4() },
    uRight: { value: new Vector3() },
    uUp: { value: new Vector3() },
    uGlow: { value: Array.from({ length: glsl.GLOWS }, () => new Vector4()) },
    uBeam: { value: Array.from({ length: glsl.BEAMS }, () => new Vector4()) },
    uBeamPower: { value: Array.from({ length: glsl.BEAMS }, () => new Vector2(0, 1)) },
    uSnowShade: { value: this.palette.snowShade },
    uShadow: { value: this.palette.shadow },
    uHaze: { value: this.palette.haze },
    uDepth: { value: this.palette.depth },
    uLight: { value: this.palette.light },
    uShade: { value: this.palette.shade },
  };

  private packs: Pack[] = [];
  private ground: Mesh;
  private puffs: Particles;
  private sparks: Particles;
  private smoke: Particles;
  private powder: Particles;
  private wrecks: Wrecks;

  /** The light in the air is drawn here first, small, and then laid over the picture. */
  private air = new WebGLRenderTarget(1, 1, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
  private airScene = new Scene();
  private veil: Mesh;

  private self!: Group;
  private flakes: Points;
  private trees: Herd;
  /** Trees that hide nobody are cheaper to draw. The others are only needed on a shared screen. */
  private sway: ShaderMaterial;
  private ghostly: ShaderMaterial;
  private decorFlags: Herd;
  private zoneFlags: Herd;
  private cabins: Herd[];
  private yards: Herd;
  /** Where smoke comes out of the houses in view. */
  private chimneys = HOUSES.map(() => new Vector3(0, 0, -1e4));
  /** And their lit windows, the lanterns of the arch, and the lights of the stand. */
  private windows = HOUSES.map(() => new Vector3(0, 0, -1e4));
  private lanterns = [0, 1, 2].map(() => new Vector3(0, 0, -1e4));
  private crowd: Herd;
  /** Where everybody stands, in the order they were met. */
  private people: number[][] = [];
  private posts: Herd;
  private archPosts: Herd;
  private stands: Herd;
  private signs: Panel[] = [];
  private banner: Panel;
  private decorNext = 0;
  private rushLines: Mesh;

  private tracks: Tracks;
  /** Arrows on the snow that show the way: where it goes at each distance. null: none. */
  way: ((s: number) => number) | null = null;
  private arrows: InstancedMesh;
  /** The chairlift at the top. */
  readonly lift: Lift;
  /** Makes one more skier, in the colours of that player. */
  readonly addActor: (look: number) => Actor;
  /** 0: solid, 1: gone. For blinking after getting up. */
  readonly fade = { value: 0 };
  /** Where a race between friends ends, 0 when there is none. */
  private goal = 0;

  private m = new Matrix4();
  private q = new Quaternion();
  private turn = new Quaternion();
  private v = new Vector3();
  private sc = new Vector3();

  /** The player's own: on a snowboard instead of skis. */
  set isOnBoard(isOn: boolean) { this.skier.isOnBoard = isOn; }

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, stencil: true, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x9fc4d8);

    const mat = (vertexShader: string, fragmentShader: string, extra: ShaderMaterialParameters = {}) =>
      new ShaderMaterial({ vertexShader, fragmentShader, uniforms: this.u, ...extra });
    // Blended but kept in the opaque queue, so render order is ours to decide.
    const blend: ShaderMaterialParameters = {
      blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneMinusSrcAlphaFactor,
      blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor, depthWrite: false,
    };
    // The stencil keeps overlapping shadows from darkening twice.
    const once: ShaderMaterialParameters = {
      ...blend, stencilWrite: true, stencilRef: 1, stencilFunc: NotEqualStencilFunc, stencilZPass: ReplaceStencilOp,
    };
    const solid = mat(glsl.objectVertex, glsl.objectFragment);
    const long = mat(glsl.objectVertex, glsl.objectFragment, { defines: { LONG: 1 } });
    const sway = this.sway = mat(glsl.objectVertex, glsl.objectFragment, { defines: { SWAY: 1 } });
    this.ghostly = mat(glsl.objectVertex, glsl.objectFragment, { defines: { SWAY: 1, GHOST: 1 } });
    const spin = mat(glsl.objectVertex, glsl.objectFragment, { defines: { SPIN: 1 } });
    const shadow = mat(glsl.shadowVertex, glsl.shadowFragment, once);
    const variant = (name: string) => [
      mat(glsl.objectVertex, glsl.objectFragment, { defines: { [name]: 1 } }),
      mat(glsl.shadowVertex, glsl.shadowFragment, { ...once, defines: { [name]: 1 } }),
    ] as const;
    const jolly = variant('JOLLY');
    const shadowSway = mat(glsl.shadowVertex, glsl.shadowFragment, { ...once, defines: { SWAY: 1 } });

    // Slope
    this.ground = new Mesh(new BufferGeometry(), mat(glsl.groundVertex, glsl.groundFragment));
    this.ground.frustumCulled = false;
    this.scene.add(this.ground);

    const trail = mat(glsl.trailVertex, glsl.trailFragment, { ...blend, side: 2 });
    this.tracks = new Tracks(this.scene, trail);

    // Obstacles
    const icy = mat(glsl.objectVertex, glsl.objectFragment, { ...blend, defines: { DRAPE: 1, ICE: 1, LONG: 1 } });
    const caps = [170, 40, 130, 70, 6, 4, 24, 6, 110, 10];
    for (let k = 0; k < KIND_COUNT; k++) {
      const swaying = k === Kind.Pine;
      this.packs.push(new Pack(
        this.scene, OBSTACLES[k](), swaying ? sway : k === Kind.Gem ? spin : k === Kind.Ice ? icy : k === Kind.Snowman ? jolly[0] : k === Kind.Log || isLine(k as Kind) ? long : solid,
        k === Kind.Ice ? null : swaying ? shadowSway : k === Kind.Snowman ? jolly[1] : shadow, caps[k],
      ));
    }
    this.packs[Kind.Ice].mesh.renderOrder = 0.5; // under tracks and shadows

    // Forest, race flags and everything else beside the course
    const decor = (geo: BufferGeometry, m: ShaderMaterial, s: ShaderMaterial, cap: number) => {
      const herd = new Herd(this.scene, geo, m, s, cap);
      herd.total = cap;
      return herd;
    };
    this.trees = decor(pine(), sway, shadowSway, DECOR_ROWS * LANDSCAPE.slots * 2);
    this.decorFlags = decor(flag(), ...variant('FLAG'), DECOR_ROWS * 2);
    this.zoneFlags = decor(flag(), ...variant('FLAG'), ZONE_FLAGS * 2);
    this.cabins = [['#a3603f', '#7d452e'], ['#b5493c', '#7f2f29']].map(([wall, beam]) => decor(cabin(wall, beam), solid, shadow, HOUSES.length));
    this.yards = decor(fence(), long, shadow, YARDS);
    this.crowd = decor(person(), ...variant('CROWD'), CROWD);
    this.posts = decor(signPost(), solid, shadow, SIGNS);
    this.archPosts = decor(archPost(), solid, shadow, 2);
    this.stands = decor(stand(), solid, shadow, 1);
    this.lift = new Lift(this.scene, long, shadow);
    this.arrows = new InstancedMesh(arrow(), mat(glsl.objectVertex, glsl.objectFragment, { ...blend, defines: { DRAPE: 1, LONG: 1, FAINT: 1 } }), ARROWS);
    this.arrows.instanceMatrix.setUsage(DynamicDrawUsage);
    this.arrows.frustumCulled = false;
    this.arrows.renderOrder = 1; // on the snow, under everything else
    this.scene.add(this.arrows);
    const panel = (w: number, h: number, px: number) => {
      const p = new Panel(w, h, px, this.u, glsl.objectVertex, glsl.objectFragment);
      this.scene.add(p.mesh);
      return p;
    };
    for (let i = 0; i < SIGNS; i++) this.signs.push(panel(2.34, 0.98, 320));
    this.banner = panel(ARCH_HALF * 2, 1.15, 1024);
    const bannerShade = new Mesh(this.banner.mesh.geometry, shadow.clone());
    (bannerShade.material as ShaderMaterial).uniforms = this.u;
    (bannerShade.material as ShaderMaterial).side = DoubleSide;
    bannerShade.frustumCulled = false;
    bannerShade.renderOrder = 2;
    this.banner.mesh.add(bannerShade);
    // Signs drawn before the font arrived are painted again.
    void document.fonts?.load('600 40px Jost').then(() => this.rebuildDecor()).catch(() => {});

    // Snow in the air
    const chunk = new Builder().add(new IcosahedronGeometry(0.5, 0), '#ffffff', [0, 0, 0], { glow: 0.25 }).build();
    this.puffs = new Particles(this.scene, chunk, solid, PUFFS, 9);
    this.smoke = new Particles(this.scene, new Builder().add(new IcosahedronGeometry(0.5, 0), '#e3e9f0', [0, 0, 0], { glow: 0.2 }).build(), solid, SMOKE, -0.35);
    // A little bluer than the ground, or a cloud of snow over snow could not be seen.
    this.powder = new Particles(this.scene, new Builder().add(new IcosahedronGeometry(0.5, 1), '#c3dcf0', [0, 0, 0], { glow: 0.35 }).build(), solid, POWDER, 1.6);
    this.wrecks = new Wrecks(this.scene, solid, shadow);
    const spark = new Builder().add(new IcosahedronGeometry(0.5, 0), '#ffd75e', [0, 0, 0], { glow: 1 }).build();
    this.sparks = new Particles(this.scene, spark, solid, SPARKS, 5);

    const r = mulberry(7);
    const fp = new Float32Array(FLAKES * 3), fs = new Float32Array(FLAKES * 4);
    for (let i = 0; i < FLAKES; i++) {
      fp.set([r() * BOX.x, r() * BOX.y, r() * BOX.z], i * 3);
      // Few big ones close by, many small ones further away: they fall and drift more slowly.
      const near = r() ** 3;
      fs.set([0.09 + near * 0.26, 0.75 + near * 1 + r() * 0.35, 0.14 + near * 0.3, r() * 6.28], i * 4);
    }
    const fg = new BufferGeometry();
    fg.setAttribute('position', new BufferAttribute(fp, 3));
    fg.setAttribute('aFlake', new BufferAttribute(fs, 4));
    const flakes = this.flakes = new Points(fg, mat(glsl.flakeVertex, glsl.flakeFragment, { ...blend, depthTest: false }));
    flakes.frustumCulled = false;
    flakes.renderOrder = 20;
    this.scene.add(flakes);

    // Speed lines
    const rp = new Float32Array(RUSH_LINES * 18), re = new Float32Array(RUSH_LINES * 18);
    for (let i = 0; i < RUSH_LINES; i++) {
      const at = [r() * BOX.x, r() * BOX.y, r() * BOX.z], len = 1.2 + r() * 2.6;
      [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]].forEach(([a, b], k) => {
        rp.set(at, (i * 6 + k) * 3);
        re.set([a, b, len], (i * 6 + k) * 3);
      });
    }
    const rg = new BufferGeometry();
    rg.setAttribute('position', new BufferAttribute(rp, 3));
    rg.setAttribute('aEnd', new BufferAttribute(re, 3));
    this.rushLines = new Mesh(rg, mat(glsl.rushVertex, glsl.rushFragment, { ...blend, side: DoubleSide }));
    this.rushLines.frustumCulled = false;
    this.rushLines.renderOrder = 19;
    this.scene.add(this.rushLines);

    // Backdrop, drawn last so only the visible part costs anything
    const mountains = new Mesh(mountainGeometry(), mat(glsl.mountainVertex, glsl.mountainFragment, { side: 2 }));
    mountains.frustumCulled = false;
    mountains.renderOrder = 9;
    const sky = new Mesh(new PlaneGeometry(2, 2), mat(glsl.skyVertex, glsl.skyFragment, { depthWrite: false }));
    sky.frustumCulled = false;
    sky.renderOrder = 10;
    this.scene.add(mountains, sky);
    this.backdrop = [mountains, sky];

    // Light in the air
    const pane = (m: ShaderMaterial, to: Scene) => {
      const mesh = new Mesh(new PlaneGeometry(2, 2), m);
      mesh.frustumCulled = false;
      to.add(mesh);
      return mesh;
    };
    pane(mat(glsl.airVertex, glsl.airFragment, { depthTest: false, depthWrite: false }), this.airScene);
    this.veil = pane(mat(glsl.airVertex, glsl.veilFragment, {
      uniforms: { uAir: { value: this.air.texture } },
      depthTest: false, depthWrite: false, blending: CustomBlending,
      blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
    }), this.scene);
    this.veil.renderOrder = 18;

    const actor = (look: number, fade: { value: number }) => {
      const group = new Group();
      this.scene.add(group);
      const coat = mat(glsl.objectVertex, glsl.objectFragment, { defines: { FADE: 1 } });
      coat.uniforms = { ...this.u, uFade: fade };
      return { group, skier: new Skier(group, coat, shadow, LOOKS[look]) };
    };
    const own = actor(0, this.fade);
    this.skier = own.skier;
    this.self = own.group;
    this.addActor = (look) => {
      const fade = { value: 0 }, { group, skier } = actor(look, fade);
      return { group, skier, fade, tracks: new Tracks(group, trail) };
    };
  }

  /** Roughly the colour along the top edge of the picture: sky over the ridge, mist while riding. */
  topColor(out: Color) {
    return out.copy(this.palette.skyTop).lerp(this.palette.mist, Math.max(1 - this.ridge, this.u.uCloud.value.z));
  }

  get frameInfo() {
    return this.renderer.info;
  }

  resize(width: number, height: number, ratio: number) {
    this.width = width;
    this.height = height;
    this.renderer.setDrawingBufferSize(width, height, ratio);
    this.u.uScreenH.value = Math.round(height * ratio);
    this.u.uDot.value = Math.max(1, Math.round(ratio));
    this.air.setSize(Math.max(1, Math.round(width * ratio * AIR_SCALE)), Math.max(1, Math.round(height * ratio * AIR_SCALE)));
    const wide = width > height * 1.05;
    const next = this.frame ? GROUP : wide ? LANDSCAPE : PORTRAIT;
    if (next !== this.layout || !this.ground.geometry.index) {
      this.layout = next;
      this.anchorX = next.ax;
      this.anchorY = next.ay;
      const near = 0.12, far = 0.75;
      if (next.yaw > 0) this.u.uBanks.value.set(far, near);
      else this.u.uBanks.value.set(near, far);
      this.cliff = null;
      this.lift.lay(next.yaw, next.tall);
      this.hill.yaw = next.yaw;
      this.clearGhosts();
      this.buildGround();
      this.rebuildDecor();
    }
  }

  /** Height of the shared picture, in metres. */
  get frameHeight() { return this.frameH; }

  /** Shows a group instead of the player's own skier. null goes back to that one. */
  setFrame(frame: Frame | null, now = false) {
    const wasOn = this.frame !== null;
    this.frame = frame;
    if (now) this.frameH = 0;
    if ((frame !== null) === wasOn) return;
    this.self.visible = frame === null;
    this.tracks.mesh.visible = frame === null;
    this.packs[Kind.Pine].mesh.material = frame ? this.ghostly : this.sway;
    this.frameH = 0;
    this.resize(this.width, this.height, this.renderer.getPixelRatio());
    this.fade.value = 0;
  }

  /** Falling snow, if the player wants it. */
  setSnow(isOn: boolean) {
    this.isSnowing = isOn;
    this.showSnow();
  }

  /** The first thing to go on a device that cannot keep up. 0: all of it, 1: half, 2: none, nor light in the air. */
  easeSnow(steps: number) {
    this.snowCut = Math.min(2, steps);
    this.showSnow();
  }

  /** A picture of one piece of clothing. */
  portrait(kind: Parameters<typeof portrait>[1], look: Parameters<typeof portrait>[2]) { return portrait(this.renderer, kind, look); }

  /** Gets ready what has not been seen yet, or the first sign down the slope would make the game stumble. */
  warmUp() {
    void this.renderer.compileAsync(this.scene, this.camera);
  }

  private showSnow() {
    this.flakes.visible = this.isSnowing && this.snowCut < 2;
    this.veil.visible = this.snowCut < 2; // the light in the air goes last
    this.flakes.geometry.setDrawRange(0, this.snowCut ? FLAKES * 0.45 : FLAKES);
  }

  /** For devices that cannot keep up: no onlookers, half the forest. */
  setThin(isThin: boolean) {
    if (isThin === this.isThin) return;
    this.isThin = isThin;
    this.crowd.mesh.visible = !isThin;
    for (const { shadow } of [this.crowd, this.trees, this.stands, this.posts]) shadow!.visible = !isThin;
    this.rebuildDecor();
  }

  private buildGround() {
    const { gridX, gridZ: [z0, z1] } = this.layout;
    const nx = gridX * 2 + 1, nz = z1 - z0 + 1;
    const p = new Float32Array(nx * nz * 3);
    const idx: number[] = [];
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const o = j * nx + i;
        p[o * 3] = i - gridX;
        p[o * 3 + 2] = z0 + j;
        if (!i || !j) continue;
        const a = o - nx - 1, b = o - nx, c = o - 1;
        if ((i + j) % 2) idx.push(a, c, b, b, c, o);
        else idx.push(a, c, o, a, o, b);
      }
    }
    this.ground.geometry.dispose();
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(p, 3));
    g.setIndex(idx);
    this.ground.geometry = g;
  }

  // --- Course objects --------------------------------------------------------

  spawn(e: Ent) {
    if (e.pace) this.movers.add(e);
    if (e.kind === Kind.Pine) { this.pines.add(e); this.ghosts[e.slot] = 0; }
    else if (e.kind !== Kind.Gem && e.kind !== Kind.Ice) this.low.add(e);
    const y = groundY(e.x, e.s) + e.alt;
    this.v.set(e.x, y, e.s);
    if (isLine(e.kind)) {
      this.packs[e.kind].add(e.slot, this.between(e.x - e.hw * Math.cos(e.turn), e.s - e.hw * Math.sin(e.turn), e.x + e.hw * Math.cos(e.turn), e.s + e.hw * Math.sin(e.turn), -e.dip));
      return;
    }
    if (e.kind === Kind.Ramp) {
      this.along(e.lean);
      this.sc.set(1, 1, 1);
      this.welcome(e);
    } else {
      const turn = e.kind === Kind.Log ? Math.sin(e.rot) * 0.12 : e.kind === Kind.Cat ? 0 : e.kind === Kind.Ice ? Math.atan(e.lean) + Math.sin(e.rot) * 0.1 : e.kind === Kind.Snowman ? this.layout.yaw + Math.sin(e.rot) * 0.4 : e.rot;
      this.q.setFromAxisAngle(UP, turn);
      this.sc.setScalar(e.scale);
      if (e.kind === Kind.Pine) this.sc.y *= 0.92 + 0.2 * Math.abs(Math.sin(e.rot * 5));
    }
    this.packs[e.kind].add(e.slot, this.m.compose(this.v, this.q, this.sc));
  }

  /** A length of fence from one point of the snow to another. */
  private between(x0: number, z0: number, x1: number, z1: number, lift0 = 0, lift1 = 0) {
    const y0 = groundY(x0, z0) + lift0, y1 = groundY(x1, z1) + lift1, flat = Math.hypot(x1 - x0, z1 - z0) || 1;
    // The posts stay upright whatever the slope.
    return this.m.makeBasis(
      this.v.set((x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2), UP, this.sc.set(-(z1 - z0) / flat, 0, (x1 - x0) / flat),
    ).setPosition((x0 + x1) / 2, (y0 + y1) / 2 - 0.03, (z0 + z1) / 2);
  }

  /** Lies on the slope, pointing down the piste. */
  private along(lean: number) {
    this.q.setFromAxisAngle(this.sc.set(1, 0, 0), Math.atan(SLOPE));
    return this.q.premultiply(this.turn.setFromAxisAngle(UP, Math.atan(lean)));
  }

  despawn(e: Ent) {
    this.movers.delete(e);
    this.pines.delete(e);
    this.low.delete(e);
    this.packs[e.kind].remove(e.slot);
  }

  private clearGhosts() {
    for (const e of this.pines) this.packs[e.kind].ghost(e.slot, (this.ghosts[e.slot] = 0));
  }

  /**
   * On a shared screen a tree can cover somebody, so those
   * that hide a skier or something to be avoided let it through.
   */
  private thinTrees(poses: Pose[], sy: number, cy: number, tan: number, dt: number) {
    for (const e of this.pines) {
      const covers = (x: number, s: number, height: number, half: number) => {
        const dx = e.x - x, dz = e.s - s, toward = dx * sy + dz * cy;
        return toward > 0.2 && toward < 12 && Math.abs(dx * cy - dz * sy) < half + 0.95 * e.scale
          && PINE_H * e.scale - SLOPE * dz > height + toward * tan;
      };
      let hides = false, isAhead = false;
      for (const p of poses) {
        const ds = e.s - p.s;
        if (ds > -3 && ds < 50) isAhead = true;
        if (ds > -12 && ds < 14 && covers(p.x, p.s, p.alt, 0.7)) { hides = true; break; }
      }
      if (isAhead) for (const o of this.low) {
        if (hides) break;
        if (o.kind === Kind.Snowman || (o.group && o.group === e.group)) continue; // part of the same row
        hides = (!o.passed || this.frame !== null) && Math.abs(o.s - e.s) < 13 && covers(o.x, o.s, 0.2, o.hw + o.r * 0.6);
      }
      const { slot } = e, was = this.ghosts[slot], now = damp(was, hides ? 1 : 0, 9, dt);
      if (Math.abs(now - was) > 0.002) this.packs[e.kind].ghost(slot, (this.ghosts[slot] = now));
    }
  }

  /** The way over a cliff: a gate at the edge and flags on both sides of the landing. */
  private placeCliff(c: Cliff) {
    this.cliff = c;
    this.u.uCliff.value.set(c.s, c.drop, c.a, c.b);
    this.u.uZone.value.set(c.x, c.lean, c.half, c.end - c.s);
    for (let i = 0; i < ZONE_FLAGS * 2; i++) {
      const k = i >> 1, gate = k === 0;
      const s = gate ? c.s - 0.6 : c.s + 7 + ((c.end - c.s - 7) * (k - 1)) / (ZONE_FLAGS - 2);
      const x = lineAt(c, s) + (i % 2 ? 1 : -1) * (c.half + 0.5);
      this.v.set(x, groundY(x, s) - 0.04, s);
      this.q.setFromAxisAngle(UP, this.layout.yaw * 0.8);
      this.m.compose(this.v, this.q, this.sc.setScalar(gate ? 0.95 : 0.7));
      this.m.toArray(this.zoneFlags.all, i * 16);
      this.zoneFlags.all[i * 16 + 3] = 2; // orange
    }
    this.zoneFlags.isChanged = true;
  }

  /** Snowballs roll and the snowcat drives, each along the path the rules gave it. */
  private moveThings(s: number, dt: number) {
    for (const e of this.movers) {
      const at = this.spot;
      moverAt(e, e === this.hit ? s : s + this.coast, at);
      const y = groundY(at.x, at.s);
      const seen = dt > 0 && Math.abs(at.s - s) < 42;
      if (e.kind === Kind.Ball) {
        const way = Math.atan2(e.drift + centerSlope(at.s) * e.pace, e.pace);
        this.q.setFromAxisAngle(this.sc.set(Math.cos(way), 0, -Math.sin(way)), (at.s * 1.06) / e.r);
        this.v.set(at.x, y + e.r * 0.92, at.s);
        if (seen && Math.random() < dt * 26) {
          this.puffs.emit(at.x + (Math.random() - 0.5) * 1.3, y + 0.15, at.s - 0.5, (Math.random() - 0.5) * 2, 1 + Math.random() * 1.6, 1, 0.14 + Math.random() * 0.22, 0.6);
        }
      } else {
        this.along(centerSlope(at.s));
        this.v.set(at.x, y + 0.03 * Math.sin(this.time * 31), at.s);
        if (seen && Math.random() < dt * 16) {
          this.puffs.emit(at.x + (Math.random() < 0.5 ? -1 : 1) * (0.8 + Math.random() * 0.4), y + 0.2, at.s - 1.9, (Math.random() - 0.5) * 1.5, 0.8 + Math.random(), -1, 0.14 + Math.random() * 0.2, 0.7);
        }
      }
      this.packs[e.kind].move(e.slot, this.m.compose(this.v, this.q, this.sc.setScalar(e.scale)));
    }
  }

  /** The player's longest run so far, marked on the slope. 0 hides it. */
  setBest(metres: number) {
    this.best = metres;
  }

  /** A finish line at this distance, 0 for none. Shows from the next reset() on. */
  setGoal(metres: number) {
    this.goal = this.u.uGoal.value = metres;
  }

  /** People near the skier celebrate. */
  cheer(amount: number) {
    this.joy = Math.max(this.joy, amount);
  }

  reset() {
    this.coast = this.coastSpeed = this.rush = this.push = this.joy = 0;
    this.hit = null;
    this.lastFlag = this.laneYaw = this.lean = 0;
    this.flagCount.length = 0;
    this.tracks.clear();
    this.fade.value = 0;
    this.puffs.clear();
    this.sparks.clear();
    this.smoke.clear();
    this.powder.clear();
    this.wrecks.clear();
    Object.assign(this.hill, { isOn: true, x: 0, z: 0, yaw: this.layout.yaw });
    this.cloud = 2;
    this.skier.reset();
    this.rebuildDecor(false); // the ramps still there are those of the last run
  }

  private rebuildDecor(hasRamps = true) {
    this.decorNext = Math.floor((this.focus.z - this.behind) / DECOR_ROW);
    for (const herd of this.beside) {
      herd.all.fill(0);
      herd.isChanged = true;
    }
    this.people.length = 0;
    for (const c of [...this.chimneys, ...this.windows, ...this.lanterns]) c.z = -1e4;
    for (const p of [...this.signs, this.banner]) p.mesh.visible = false;
    this.u.uBest.value = this.best;
    this.fillDecor(true);
    if (hasRamps) for (const e of this.low) if (e.kind === Kind.Ramp) this.welcome(e);
  }

  private fillDecor(all = false) {
    const last = Math.floor((this.focus.z - this.behind) / DECOR_ROW) + DECOR_ROWS;
    // Back at the top for another race.
    if (!all && this.decorNext > last + 4) { this.rebuildDecor(); return; }
    if (!all && this.decorNext >= last) return;
    while (this.decorNext < last) this.decorRow(this.decorNext++);
    this.seatPeople();
    for (const herd of this.beside) herd.isChanged = true;
  }

  /** Only those still around are drawn. */
  private seatPeople() {
    const from = this.focus.z - this.behind - 6, { crowd } = this;
    this.people = this.people.filter((at) => at[14] > from).slice(-CROWD);
    this.people.forEach((at, i) => crowd.all.set(at, i * 16));
    crowd.total = this.people.length;
    crowd.isChanged = true;
  }

  /** Metres of scenery kept uphill of the middle of the picture. */
  private get behind() { return this.frame ? 58 : DECOR_BEHIND; }

  private get beside() {
    return [this.trees, this.decorFlags, ...this.cabins, this.yards, this.crowd, this.posts, this.archPosts, this.stands];
  }

  private bankY(off: number) {
    const e = Math.max(Math.abs(off) - HALF_WIDTH, 0);
    const b = this.u.uBanks.value;
    return ((off < 0 ? b.x : b.y) * e * e) / (e + 5);
  }

  private decorRow(row: number) {
    const r = mulberry(row * 7919 + 13);
    const i = ((row % DECOR_ROWS) + DECOR_ROWS) % DECOR_ROWS;
    const nearSide = this.layout.yaw > 0 ? 1 : -1;
    const { slots } = this.layout;
    const s = row * DECOR_ROW;
    const put = (herd: Herd, at: number, off: number, z: number, scale: number, turn: number) => {
      const x = centerX(z) + off;
      this.v.set(x, groundY(x, z) + this.bankY(off) - 0.05, z);
      this.q.setFromAxisAngle(UP, turn);
      this.m.compose(this.v, this.q, this.sc.setScalar(scale));
      this.m.toArray(herd.all, at * 16);
    };
    const marks = this.marks(row, s, nearSide, put, r);

    const village = this.villageBy(s);
    HOUSES.forEach((h, k) => {
      const z = village + h.at, side = -nearSide * h.side;
      if (z < s || z >= s + DECOR_ROW) return;
      const { off, size } = this.house(k, nearSide);
      // Turned to the piste, and enough to the camera to show its windows.
      const turn = -side * h.turn + this.layout.yaw * 0.55;
      put(this.cabins[h.look], k, off, z, size, turn);
      this.chimneys[k].set(0.9, 3.7, -0.5).applyMatrix4(this.m);
      this.windows[k].set(0, 1.2, 1.6).applyMatrix4(this.m);
      if (!size) this.chimneys[k].z = this.windows[k].z = -1e4;
      // Its yard: a low fence on the side of the piste and round the corners.
      const front = off - side * 2.9, from = z - 3.1, to = z + 3.1;
      const corners: [number, number, number, number][] = [[front, from, front, from + 2.05], [front, from + 4.15, front, to], [front, from, front + side * 1.9, from], [front, to, front + side * 1.9, to]];
      corners.forEach(([a, z0, b, z1], n) => {
        if (size) this.between(centerX(z0) + a, z0, centerX(z1) + b, z1, this.bankY(a), this.bankY(b)).toArray(this.yards.all, (k * 4 + n) * 16);
        else this.yards.all.fill(0, (k * 4 + n) * 16, (k * 4 + n + 1) * 16);
      });
    });
    const isVillage = Math.abs(s - village) < 24;

    for (const side of [-1, 1]) {
      const near = side === nearSide;
      for (let k = 0; k < slots; k++) {
        const at = (i * slots * 2 + (side < 0 ? 0 : slots) + k);
        const edge = (near ? 3.4 : 2.4) + k * 2.7 + (r() - 0.5) * 2;
        const thick = 0.5 + 0.5 * Math.sin(row * 0.21 + side * 2 + k * 0.7);
        let size = 0.75 + r() * 0.75;
        if (near) size *= 0.72;
        if (r() > 0.42 + thick * 0.5 - (near ? 0.2 : 0)) size = 0;
        if (this.isThin && (row + k) % 2) size = 0;
        if (k < 3 && (marks === side || marks === 2)) size = 0;
        if (isVillage && HOUSES.some((h, n) => {
          const { off } = this.house(n, nearSide);
          return off * side > 0 && Math.abs(village + h.at - s) < 4.4 && Math.abs(HALF_WIDTH + edge - Math.abs(off)) < 4;
        })) size = 0;
        let off = side * (HALF_WIDTH + edge);
        // A small grove on the summit, right behind the start.
        if (row <= -3 && row >= -7 && k < 2) {
          off = side * (2.6 + r() * 4.5);
          size = row % 2 || k ? 0.7 + r() * 0.45 : 0;
        }
        // On wide screens the title and the buttons are over the far bank: nothing dark behind them.
        if (!near && !this.layout.tall && ((row > -10 && row < -1 && k < 4) || (row > 0 && row < 8 && k < 5))) size = 0;
        const z = s + (r() - 0.5) * DECOR_ROW;
        if (z < 20 && this.lift.isUnder(off, z)) size = 0;
        put(this.trees, at, off, z, size, r() * 6.28);
      }
      // Turned to the camera, so the fabric always shows its full face.
      const flagAt = i * 2 + (side < 0 ? 0 : 1);
      put(this.decorFlags, flagAt, side * FLAG_OFF, s, hasFlag(row) ? 1 : 0, this.layout.yaw * 0.8);
      this.decorFlags.all[flagAt * 16 + 3] = this.flagsUntil(row) % 2; // red or blue
    }
    this.trees.total = DECOR_ROWS * slots * 2;
  }

  /** The middle of the nearest village. */
  private villageBy(s: number) {
    const at = VILLAGE_FIRST + Math.max(0, Math.round((s - VILLAGE_FIRST) / VILLAGE_EVERY)) * VILLAGE_EVERY;
    return this.goal && Math.abs(s - this.goal - 6) < Math.abs(s - at) ? this.goal + 6 : at;
  }

  /** Where a house stands with this camera. Those on the near side must not cover the piste. */
  private house(k: number, nearSide: number) {
    const h = HOUSES[k], side = -nearSide * h.side;
    const more = h.side > 0 || this.layout.tall ? 0 : 1.6;
    return { off: side * (HALF_WIDTH + h.back + more), size: h.size };
  }

  /** A few people wait by every jump. */
  private welcome(ramp: Ent) {
    const near = this.layout.yaw > 0 ? 1 : -1, room = Math.abs(this.layout.yaw) > 0.6 ? 1.3 : 0, r = mulberry(Math.floor(ramp.s * 31));
    for (let k = 0; k < 9; k++) {
      const side = k % 2 ? 1 : -1, z = ramp.s + 1 + k * 1.05 + r() * 0.6, off = side * (FLAG_OFF + 1 + (side === near ? room : 0) + r() * 1.1), x = centerX(z) + off;
      const size = r() < 0.3 ? 0.72 : 0.98 + r() * 0.16;
      this.q.setFromAxisAngle(UP, this.layout.yaw * 0.6 - side * 0.45 + (r() - 0.5) * 0.5);
      this.m.compose(this.v.set(x, groundY(x, z) + this.bankY(off) - 0.05, z), this.q, this.sc.setScalar(size));
      this.people.push(this.m.toArray());
    }
    this.seatPeople();
    // What follows here composes its own matrix.
    this.along(ramp.lean);
    this.sc.set(1, 1, 1);
    this.v.set(ramp.x, groundY(ramp.x, ramp.s), ramp.s);
  }

  /**
   * Signs, arches, the hot chocolate stand and the people around them, for one row.
   * Tells which side to keep free of trees: -1, 1, 2 for both, 0 for none.
   */
  private marks(
    row: number, s: number, near: number,
    put: (herd: Herd, at: number, off: number, z: number, scale: number, turn: number) => void, r: () => number,
  ) {
    if (row < 1) return 0;
    const face = this.layout.yaw;
    // Seen from the side, what stands here would cover the edge of the piste: further back then.
    const room = Math.abs(face) > 0.6 ? 1.3 : 0;
    const isHere = (z: number) => z >= s && z < s + DECOR_ROW;
    const people = (count: number, side: number, z: number, spread: number) => {
      for (let k = 0; k < count; k++) {
        const size = r() < 0.25 ? 0.72 : 0.98 + r() * 0.16;
        const at = z + (count > 1 ? (k / (count - 1) - 0.5) * spread : 0) + (r() - 0.5) * 0.5;
        put(this.crowd, 0, side * (FLAG_OFF + 1 + (side === near ? room : 0) + (k % 2) * 0.75 + r() * 0.4), at, size, face * 0.6 - side * 0.45 + (r() - 0.5) * 0.5);
        this.people.push(this.m.toArray());
      }
    };
    const board = (index: number, side: number, z: number, text: string, back: string, ink: string) => {
      const off = side * (FLAG_OFF + 2.35 + (side === near ? room : 0)), x = centerX(z) + off, panel = this.signs[index];
      put(this.posts, index, off, z, 1.2, face);
      panel.write(text, back, ink);
      panel.mesh.position.set(x + Math.sin(face) * 0.03, groundY(x, z) + this.bankY(off) + 1.5, z + Math.cos(face) * 0.03);
      panel.mesh.scale.setScalar(1.2);
      panel.mesh.rotation.y = face;
      panel.mesh.visible = true;
    };

    const mark = Math.round(s / SIGN_EVERY) * SIGN_EVERY;
    const isArch = mark > 0 && mark % ARCH_EVERY === 0;
    if (mark > 0 && isHere(mark)) {
      const text = `${mark.toLocaleString('es-MX')} m`;
      if (isArch) {
        const x = centerX(mark), y = groundY(x, mark), isGoal = mark === this.goal;
        for (const side of [-1, 1]) {
          put(this.archPosts, side < 0 ? 0 : 1, side * ARCH_HALF, mark, 1, 0);
          this.lanterns[side < 0 ? 0 : 1].set(0, 6.4, 0).applyMatrix4(this.m);
          people(isGoal ? 13 : 7, side, mark + 1.5, isGoal ? 18 : 13);
        }
        if (isGoal) this.banner.write('META', '', '#1d3a52', 1);
        else this.banner.write(text, '#e4483a', '#ffffff', 3);
        this.banner.mesh.position.set(x, y + 5.55, mark);
        this.banner.mesh.visible = true;
      } else {
        board((mark / SIGN_EVERY) % (SIGNS - 1), near, mark, text, '#ffffff', '#1d3a52');
        people(2 + Math.floor(r() * 2), near, mark + 4.6, 2);
        if (r() < 0.6) people(1 + Math.floor(r() * 2), -near, mark + 1, 1.2);
      }
    }
    const own = this.best;
    const crowded = own > 0 && Math.abs(own - Math.round(own / SIGN_EVERY) * SIGN_EVERY) < 12;
    if (own > 0 && isHere(own)) board(SIGNS - 1, crowded ? -near : near, own, 'Tu récord', '#ffc93a', '#1d3a52');

    const village = this.villageBy(s), at = village % VILLAGE_EVERY === VILLAGE_FIRST ? village : -1e4;
    if (isHere(at)) {
      put(this.stands, 0, near * (FLAG_OFF + 2.9), at, 1.1, face * 0.8);
      this.lanterns[2].set(0, 2, 0.9).applyMatrix4(this.m);
      people(4, near, at + 3.8, 3.2);
    }
    // The village comes out to watch.
    if (at > 0) {
      if (isHere(at - 9)) people(5, -near, at - 9, 6);
      if (isHere(at - 5)) people(4, near, at - 5, 4);
      if (isHere(at + 2)) people(6, -near, at + 2, 8);
      if (isHere(at + 11)) { people(4, -near, at + 11, 4); people(3, near, at + 11, 3); }
    }
    // And there is a group wherever the snow falls away.
    const cliff = nextCliff(s);
    if (isHere(cliff.s + 5)) for (const side of [-1, 1]) people(4, side, cliff.s + 5, 5);

    if (Math.abs(s - mark) < 8 && mark > 0) return isArch ? 2 : near;
    if (own > 0 && Math.abs(s - own) < 5) return crowded ? -near : near;
    return Math.abs(s - at) < 6 ? near : 0;
  }

  // --- Effects ---------------------------------------------------------------

  /** Flags on one side down to this row: they alternate however close they stand. */
  private flagsUntil(row: number) {
    const n = this.flagCount;
    while (n.length <= row) n.push((n[n.length - 1] ?? 0) + (hasFlag(n.length) ? 1 : 0));
    return row < 0 ? 0 : n[row];
  }

  /** Flags swing when the skier brushes them. */
  private touchFlags(p: Pose) {
    const flagAt = Math.floor(p.s / FLAG_ROW);
    if (flagAt === this.lastFlag) return;
    this.lastFlag = flagAt;
    if (!hasFlag(flagAt)) return;
    const z = flagAt * FLAG_ROW, off = p.x - centerX(p.s), side = Math.sign(off);
    const touch = Math.abs(off) - (FLAG_OFF - 1.15);
    if (touch < 0 || p.alt > 1.5) return;
    const x = centerX(z) + side * FLAG_OFF;
    this.u.uBrush.value[this.brush++ % 2].set(x, z, this.time, side * Math.min(1, 0.35 + touch));
    this.burst(x, groundY(x, z) + 0.5, z, 5, 1.6, p.speed * 0.4);
  }


  /** Trees and the like shiver when grazed. */
  graze(e: Ent, power: number) {
    this.u.uShake.value.set(e.x, e.s, this.time, power);
    if (e.kind === Kind.Pine) {
      const y = groundY(e.x, e.s);
      for (let i = 0; i < 12 * power; i++) {
        const a = Math.random() * 6.28, r = 0.3 + Math.random() * 0.8;
        this.puffs.emit(
          e.x + Math.cos(a) * r, y + 1 + Math.random() * 2, e.s + Math.sin(a) * r,
          Math.cos(a) * 1.4, 0.5 + Math.random(), Math.sin(a) * 1.4, 0.1 + Math.random() * 0.2, 0.6 + Math.random() * 0.5,
        );
      }
    }
  }

  /** A snowman bursts as somebody goes through it: what it was made of flies on ahead. */
  smash(e: Ent, speed: number, heading: number) {
    const y = groundY(e.x, e.s), calm = this.reducedMotion ? 0.45 : 1, sin = Math.sin(heading), cos = Math.cos(heading);
    const throwOut = (pool: Particles, up: number, half: number, size: number, count: number, force: number, carry: number, life: number) => {
      for (let i = 0; i < count * calm; i++) {
        const a = Math.random() * 6.28, r = Math.random() * half, f = force * calm * (0.3 + Math.random() * 0.9), v = speed * carry * (0.6 + Math.random() * 0.6);
        pool.emit(
          e.x + Math.cos(a) * r, y + up + (Math.random() - 0.4) * half, e.s + Math.sin(a) * r,
          sin * v + Math.cos(a) * f, (1.2 + Math.random() * 3.6) * calm, cos * v + Math.sin(a) * f, size * (0.6 + Math.random() * 0.7), life * (0.7 + Math.random() * 0.6),
        );
      }
    };
    // Each ball breaks into lumps, and between them there is a cloud of powder.
    throwOut(this.powder, 0.9, 0.7, 1.15, 14, 3.4, 1.15, 0.75);
    throwOut(this.powder, 1.2, 0.8, 0.6, 14, 5, 1.5, 0.9);
    throwOut(this.puffs, 0.55, 0.6, 0.72, 10, 5, 0.9, 1.25);
    throwOut(this.puffs, 1.3, 0.45, 0.56, 9, 4.8, 1.2, 1.2);
    throwOut(this.puffs, 1.9, 0.3, 0.42, 7, 4.4, 1.4, 1.1);
    throwOut(this.puffs, 1, 0.8, 0.2, 20, 5, 1.6, 0.8);
    this.wrecks.add(e.x, y, e.s, speed, heading, calm);
    this.jolt(0.2);
    this.cheer(0.8);
  }

  sparkle(e: Ent) {
    const y = groundY(e.x, e.s) + e.alt;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * 6.28 + Math.random();
      this.sparks.emit(e.x, y, e.s, Math.cos(a) * 3.4, 1.5 + Math.random() * 2.5, Math.sin(a) * 3.4 + this.speed * 0.8, 0.24, 0.45 + Math.random() * 0.2);
    }
  }

  burst(x: number, y: number, z: number, count: number, force: number, drift = 0) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * 6.28, f = force * (0.35 + Math.random() * 0.75);
      this.puffs.emit(
        x + Math.cos(a) * 0.3, y + 0.15 + Math.random() * 0.4, z + Math.sin(a) * 0.3,
        Math.cos(a) * f, 1 + Math.random() * force * 0.9, Math.sin(a) * f + drift, 0.16 + Math.random() * 0.4, 0.5 + Math.random() * 0.7,
      );
    }
  }

  /** A bit of snow thrown up by another skier. */
  puff(x: number, y: number, z: number, vx: number, vy: number, vz: number) {
    this.puffs.emit(x, y, z, vx, vy, vz, 0.1 + Math.random() * 0.2, 0.3 + Math.random() * 0.4);
  }

  /** Sparks trailing the rare trick. */
  glitter() {
    const g = this.skier.group.position;
    const a = Math.random() * 6.28;
    this.sparks.emit(g.x + Math.cos(a) * 0.8, g.y + 0.4 + Math.random() * 1.4, g.z + Math.sin(a) * 0.8, Math.cos(a) * 1.5, 0.5, Math.sin(a) * 1.5 + this.speed * 0.6, 0.2, 0.5);
  }

  /** What flies off while sliding: sparks from a rail, the snow that lay on top of a fence. */
  scrape(p: Pose, y: number, isMetal: boolean, dt: number) {
    const count = Math.floor(dt * (isMetal ? 46 : 60) * (this.reducedMotion ? 0.4 : 1) + Math.random());
    for (let i = 0; i < count; i++) {
      const out = (Math.random() - 0.5) * 2, back = Math.random() * 0.5;
      const x = p.x + out * 0.15 - Math.sin(p.heading) * back, z = p.s - back;
      if (isMetal) this.sparks.emit(x, y, z, out * 2.2, 0.8 + Math.random() * 2.4, p.speed * (0.35 + Math.random() * 0.4), 0.1 + Math.random() * 0.12, 0.2 + Math.random() * 0.25);
      else this.puffs.emit(x, y, z, out * 2.4, 0.8 + Math.random() * 1.8, p.speed * (0.3 + Math.random() * 0.3), 0.1 + Math.random() * 0.18, 0.35 + Math.random() * 0.35);
    }
  }

  jolt(amount: number) {
    if (this.reducedMotion) return;
    this.shake = Math.max(this.shake, amount);
    this.punch = Math.max(this.punch, amount);
  }

  private smokeUp(dt: number) {
    if (!this.isThin && !this.reducedMotion) for (const c of this.chimneys) {
      if (Math.abs(c.z - this.focus.z) < 50 && Math.random() < dt * 1.6) this.smoke.emit(c.x, c.y, c.z, 0.3 + Math.random() * 0.3, 0.7 + Math.random() * 0.4, (Math.random() - 0.5) * 0.3, 0.5 + Math.random() * 0.35, 2.4 + Math.random());
    }
    this.smoke.update(dt);
  }

  private spray(p: Pose, dt: number, powder: boolean) {
    const bite = Math.abs(p.turnRate) * 0.17 + Math.max(0, Math.abs(p.heading) - 0.22) * 1.1 + (powder ? 0.7 : 0);
    const rate = p.speed * (0.35 + bite * 5.5);
    const count = Math.min(6, Math.floor(rate * dt + Math.random()));
    const y = this.skier.group.position.y;
    // Snow is thrown to the outside of the turn.
    const outside = -Math.sign(p.heading + p.turnRate * 0.1) || 1;
    for (let i = 0; i < count; i++) {
      const back = Math.random() * 0.9;
      const hard = Math.min(1.4, bite);
      this.puffs.emit(
        p.x + outside * (0.2 + Math.random() * 0.2) - Math.sin(p.heading) * back, y + 0.08, p.s - back,
        outside * (0.6 + Math.random() * 4.2 * hard) + Math.sin(p.heading) * p.speed * 0.35,
        0.6 + Math.random() * 3.4 * hard, p.speed * (0.25 + Math.random() * 0.3),
        0.09 + Math.random() * (0.14 + 0.26 * hard), 0.3 + Math.random() * 0.45,
      );
    }
  }

  /** Which lamps can be seen, and where they are on the picture. */
  private lightAir(p: Pose, sy: number, cy: number, sp: number, cp: number) {
    const u = this.u, cam = this.camera, { focus } = this, night = this.palette.night;
    u.uShafts.value = this.veil.visible ? this.palette.shafts : 0;
    u.uPane.value.set(cam.left, cam.bottom, cam.right - cam.left, cam.top - cam.bottom);
    u.uRight.value.set(cy, 0, -sy);
    u.uUp.value.set(-sy * sp, cp, -cy * sp);
    const across = (x: number, z: number) => x * cy - z * sy, up = (x: number, y: number, z: number) => y * cp - (x * sy + z * cy) * sp;
    let glows = 0, beams = 0;
    // Lit before it is quite dark.
    const dusk = smooth(night * 3.2) * (0.45 + 0.55 * night);
    const glow = (at: Vector3, reach: number, power: number) => {
      if (glows >= glsl.GLOWS || Math.abs(at.z - focus.z) > 55) return;
      const x = at.x - focus.x, y = at.y - focus.y, z = at.z - focus.z;
      u.uGlow.value[glows++].set(across(x, z), up(x, y, z), reach, power * dusk);
    };
    const beam = (x: number, y: number, z: number, dx: number, dy: number, dz: number, power: number, reach: number) => {
      if (beams >= glsl.BEAMS || Math.abs(z - focus.z) > 55) return;
      u.uBeam.value[beams].set(across(x - focus.x, z - focus.z), up(x - focus.x, y - focus.y, z - focus.z), across(dx, dz), up(dx, dy, dz));
      u.uBeamPower.value[beams++].set(power, reach);
    };
    if (dusk > 0.01) {
      for (const at of this.lanterns) glow(at, 5.5, 0.75);
      for (const at of this.windows) glow(at, 4.6, 0.5);
      if (!this.frame && this.skier.crashT < 0) {
        const g = this.skier.group.position, turn = p.heading * 0.7;
        beam(g.x, g.y + 1.55, g.z + 0.2, Math.sin(turn), -SLOPE - 0.06, Math.cos(turn), 0.62 * smooth(night * 1.4), 7);
      }
    }
    for (const e of this.movers) {
      if (e.kind !== Kind.Cat) continue;
      // Its lights are on by day too, only fainter.
      const at = this.spot;
      moverAt(e, e === this.hit ? p.s : p.s + this.coast, at);
      beam(at.x, groundY(at.x, at.s) + 1, at.s + 1.6, centerSlope(at.s), -SLOPE - 0.04, 1, 0.16 + 0.6 * dusk, 6);
    }
    while (glows < glsl.GLOWS) u.uGlow.value[glows++].w = 0;
    while (beams < glsl.BEAMS) u.uBeamPower.value[beams++].x = 0;
  }

  /** They stay where they are and grow as they come into view. */
  private showWay(s: number) {
    const { way, arrows } = this;
    arrows.visible = way !== null;
    if (!way) return;
    const first = Math.ceil((s + 2.5) / ARROW_GAP);
    for (let i = 0; i < ARROWS; i++) {
      const z = (first + i) * ARROW_GAP, ahead = z - s, last = ARROWS * ARROW_GAP;
      const size = smooth(Math.min((ahead - 2.5) / 2, (last - ahead) / 8, 1));
      this.q.setFromAxisAngle(UP, Math.atan((way(z + 2) - way(z - 2)) / 4));
      arrows.setMatrixAt(i, this.m.compose(this.v.set(way(z), 0, z), this.q, this.sc.setScalar(Math.max(0.001, size))));
    }
    arrows.instanceMatrix.needsUpdate = true;
  }

  // --- Frame -----------------------------------------------------------------

  setShot(shot: Shot, now = false) {
    this.shot = shot;
    if (!now) return;
    this.zoom = this.zoomFor(shot);
    this.follow = this.isHome ? 0.5 : 1;
    this.ridge = shot === 'run' && this.focus.z > HILL_GONE ? 0 : 1;
  }

  private get isHome() { return this.shot === 'home' || this.shot === 'lift'; }

  private zoomFor(shot: Shot) {
    if (shot === 'dress') return (!this.layout.tall ? DRESS_WIDE : this.height < 720 ? DRESS_TALL * 1.15 : DRESS_TALL) / this.full;
    return shot === 'home' ? 0.7 : shot === 'lift' ? 0.57 : shot === 'run' ? 1 : 0.74;
  }

  /** dt drives motion (0 while paused); realDt drives the camera. */
  render(dt: number, realDt: number, p: Pose, powder: boolean, distance: number) {
    const u = this.u, { layout } = this;
    this.time += dt;
    u.uTime.value = this.time;
    this.stage = samplePalette(distance, this.palette);
    const pal = this.palette;

    // Skier and what it leaves behind
    const { frame } = this;
    if (!frame) this.skier.update(dt, p, this.isHome || this.shot === 'dress' ? 0.55 : 0, this.viewDir);
    if (!frame && dt > 0 && this.skier.crashT < 0 && this.shot === 'run') {
      if (p.grounded && !p.grind) this.spray(p, dt, powder);
      this.touchFlags(p);
      this.tracks.update(p, powder, this.skier.isOnBoard);
    }
    // After a crash the rest of the mountain keeps going for a while.
    this.coastSpeed = this.skier.crashT >= 0 ? this.coastSpeed * Math.exp(-0.7 * dt) : p.speed;
    if (this.skier.crashT >= 0) this.coast += this.coastSpeed * dt;
    this.lift.show(this.focus.z < 70);
    this.lift.update(dt);
    this.moveThings(p.s, dt);
    this.showWay(p.s);
    this.joy = damp(this.joy, 0, 0.9, dt);
    u.uJoy.value.set(Math.min(1, this.joy), this.reducedMotion ? 0.12 : 1);
    this.puffs.update(dt);
    this.powder.update(dt);
    this.wrecks.update(dt);
    this.smokeUp(dt);
    this.sparks.update(dt);

    // Framing: enough slope ahead for the current speed, whatever the screen shape.
    const upright = layout.tall;
    this.speed = damp(this.speed, this.shot === 'run' ? p.speed : 12, 1.5, realDt);
    this.zoom = damp(this.zoom, this.zoomFor(this.shot), this.shot === 'home' || this.shot === 'dress' ? 6 : 2.6, realDt);
    const calm = this.shot === 'run' ? 1 : 0;
    // The faster, the higher up the screen: more slope ahead without shrinking everything.
    const fast = Math.min(1, Math.max(0, (this.speed - 18) / 13));
    const ay = layout.ay + 0.16 * fast, ax = layout.ax * (1 + 0.3 * fast);
    this.push = damp(this.push, this.shot === 'run' && !this.reducedMotion ? this.rush : 0, 4, realDt);
    u.uRush.value = this.reducedMotion || !calm ? 0 : fast * 0.75 + this.push * 0.5;
    this.rushLines.visible = u.uRush.value > 0.02;
    if (!frame) this.anchorX = damp(this.anchorX, calm ? ax : this.shot === 'dress' ? (upright ? 0 : -0.45) : !this.isHome && !upright ? -0.24 : 0, 2.6, realDt);
    if (!frame) this.anchorY = damp(this.anchorY, calm ? ay : this.shot === 'dress' ? (upright ? (this.height < 720 ? 0.4 : 0.28) : -0.12) : !this.isHome ? (upright && this.height < 720 ? 0.5 : 0.3) : upright ? -0.2 : -0.36, 2.6, realDt);

    // On tall screens the slope leaves by the side, so at speed the camera also looks straighter down it.
    // It also turns with the piste, looking well ahead so that it does so slowly.
    const lane = Math.atan((centerX(p.s + 46) - centerX(p.s - 4)) / 50);
    this.laneYaw = damp(this.laneYaw, lane * (this.reducedMotion ? 0.4 : 0.55), this.reducedMotion ? 1.2 : 2.2, realDt);
    const yaw = layout.yaw * (upright ? 1 - 0.55 * fast : 1) + this.laneYaw;
    const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(layout.pitch), cp = Math.cos(layout.pitch);
    const fx = Math.abs(sy), fy = sp * cy + SLOPE * cp;
    const aspect = this.width / this.height;
    const ahead = 21 + Math.max(0, this.speed - 11) * 0.62 + Math.max(0, this.speed - 22) * 0.2;
    const full = Math.max(
      (ahead * fy * 2) / (1 + ay),
      (ahead * fx * 2) / ((1 + Math.abs(ax)) * aspect),
      layout.minW / aspect,
    );
    this.full = full;
    this.punch = damp(this.punch, 0, 5, realDt);
    this.closeUp = damp(this.closeUp, this.bigAir && !this.reducedMotion ? 1 : 0, 5, realDt);
    const body = frame ? this.focus : this.skier.group.position;
    // Mostly the piste, partly the skier: both rows of flags stay in the picture,
    // and on tall screens it leans towards where the piste goes next.
    const cx = centerX(p.s), across = upright ? 0.42 : 0.72;
    const next = calm && upright ? (centerX(p.s + 26) - cx - 26 * Math.tan(this.laneYaw)) * 0.32 : 0;
    this.lean = damp(this.lean, next, 3, realDt);
    this.hug = damp(this.hug, calm ? across : 1, 2.6, realDt);
    // The piste stays in the picture while the chairs come in from the side.
    const bodyX = this.shot === 'lift' ? Math.max(-4.2, Math.min(4.2, body.x)) : body.x;
    const targetX = cx + (bodyX - cx) * this.hug + this.lean;
    // Whoever comes on the lift comes towards the camera, which goes only part of the way to meet them.
    this.follow = damp(this.follow, this.isHome ? 0.5 : 1, 2.6, realDt);
    const depth = this.skier.crashT >= 0 ? body.z : p.s < 0 ? p.s * this.follow : p.s;
    const rise0 = (x: number, s: number) => -SLOPE * s + 0.45 * (groundY(x, s) - lipY(x, s) + SLOPE * s) + 0.6;
    if (frame) this.focus.set(cx, rise0(cx, frame.at), frame.at);
    else this.focus.set(targetX, rise0(targetX, depth), depth);

    let H = full * this.zoom * (1 - this.punch * 0.05) * (1 - this.closeUp * 0.07) * (1 + this.push * 0.045);
    if (frame) {
      // The smallest picture that holds every point, with the room asked for around them.
      let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity;
      for (let i = 0; i < frame.points.length; i += 3) {
        const x = frame.points[i], z = frame.points[i + 2];
        const dx = x - this.focus.x, dy = groundY(x, z) + frame.points[i + 1] - this.focus.y, dz = z - this.focus.z;
        const across = dx * cy - dz * sy, up = dy * cp - (dx * sy + dz * cy) * sp;
        l = Math.min(l, across); r = Math.max(r, across); b = Math.min(b, up); t = Math.max(t, up);
      }
      const roomX = 1 - frame.left - frame.right, roomY = 1 - frame.top - frame.bottom;
      const wish = Math.max((t - b) / roomY, (r - l) / roomX / aspect);
      const jump = this.frameH === 0;
      this.frameH = jump ? wish : damp(this.frameH, wish, wish > this.frameH ? 3 : 1.4, realDt);
      H = this.frameH * (1 - this.punch * 0.03);
      const midX = (l + r) / 2 - ((frame.left - frame.right) / 2) * H * aspect, midY = (b + t) / 2 + ((frame.top - frame.bottom) / 2) * H;
      const toX = (-midX * 2) / (H * aspect), toY = (-midY * 2) / H;
      this.anchorX = jump ? toX : damp(this.anchorX, toX, 3, realDt);
      this.anchorY = jump ? toY : damp(this.anchorY, toY, 3, realDt);
    }
    const W = H * aspect;

    const cam = this.camera;
    cam.left = (-(1 + this.anchorX) * W) / 2;
    cam.right = ((1 - this.anchorX) * W) / 2;
    cam.bottom = (-(1 + this.anchorY) * H) / 2;
    cam.top = ((1 - this.anchorY) * H) / 2;
    cam.updateProjectionMatrix();
    this.viewDir.set(sy * cp, sp, cy * cp);
    this.shake = damp(this.shake, 0, 7, realDt);
    const jx = Math.sin(this.time * 61) * this.shake * 0.35, jy = Math.sin(this.time * 47 + 1) * this.shake * 0.35;
    cam.position.copy(this.focus).addScaledVector(this.viewDir, 130);
    cam.lookAt(this.focus);
    cam.position.x += jx;
    cam.position.y += jy;
    cam.updateMatrixWorld();

    // World uniforms
    u.uKnotAt.value = Math.floor(this.focus.z / BEND) - 7;
    for (let k = 0; k < glsl.KNOTS; k++) u.uKnots.value[k] = knot(u.uKnotAt.value + k);
    // Two cells at a time: the triangles lean one way and the other in turn, and moving by
    // one would turn every one of them over.
    u.uGrid.value.set(CELL, 2 * Math.floor(this.focus.x / CELL / 2), 2 * Math.floor(this.focus.z / CELL / 2), 0);
    const start = layout.tall ? 3.5 : 3, strength = layout.tall ? 0.055 : 0.085;
    const rise = sp + cp * SLOPE * cy;
    const crest = start + rise / (2 * strength * cp);
    const { hill } = this;
    if (hill.isOn && this.shot === 'run' && Math.abs(this.focus.z - hill.z) > HILL_GONE) hill.isOn = false;
    if (!hill.isOn && this.cloud === 2 && (this.shot === 'over' || this.shot === 'home')) this.cloud = 0;
    if (this.cloud < 2) {
      this.cloud = Math.min(this.cloud + realDt / (this.cloud < 1 ? 0.4 : 0.9), hill.isOn ? 2 : 1);
      if (this.cloud === 1) {
        Object.assign(hill, { isOn: true, x: this.focus.x, z: this.focus.z, yaw });
        this.ridge = 1;
      }
    }
    this.ridge = damp(this.ridge, this.shot === 'run' || !hill.isOn ? 0 : 1, 1.6, realDt);
    for (const mesh of this.backdrop) mesh.visible = hill.isOn;
    u.uRidge.value = hill.isOn ? 1 : 0;
    u.uMistBand.value.set(layout.tall ? 0.8 : 0.74, (1 - this.ridge) * this.mist);
    u.uHill.value.set(hill.x, hill.z);
    u.uAway.value.set(-Math.sin(hill.yaw), -Math.cos(hill.yaw));
    u.uBend.value.set(start, hill.isOn ? strength : 0, 15, crest - start + 1.5);
    const crestH = crest * rise - cp * strength * (crest - start) * (crest - start);
    // The cloud hides everything from where the hill begins to bend.
    const height = (up: number) => (1 + this.anchorY + (2 * up) / H) / 2, from = height(start * rise);
    u.uCloud.value.set(from - 0.08, from + (height(crestH) - from) * 0.5, smooth(1 - Math.abs(this.cloud - 1)));
    // How far up the picture the place of the hill is by now.
    const hx = hill.x - this.focus.x, hz = hill.z - this.focus.z, climbed = -(hx * sy + hz * cy) * sp - SLOPE * hz * cp;
    // The backdrop is far away: it does not grow with the camera zoom.
    const far = frame ? H * 1.2 : layout.tall ? full : full * 1.7;
    // And it rises more slowly than the hill, which hides it little by little on the way down.
    const horizon = this.anchorY + (2 * (crestH + 0.6 * climbed)) / H;
    u.uView.value.set(far * aspect, far, horizon);
    u.uDisc.value.set(pal.sunX * Math.min(1.6, aspect * 2.1), pal.sunY * (full / 34) * (layout.tall ? 1 : 1.25) + 0.3, pal.sunSize);
    u.uScroll.value = p.s * 0.02 - this.laneYaw * 14;
    u.uNight.value = pal.night;
    u.uLamp.value.set(body.x - this.focus.x, body.z - this.focus.z, smooth(pal.night));
    // Light direction is authored in camera terms, turn it into world space.
    u.uSunDir.value.set(pal.dir.x * cy + pal.dir.z * sy, pal.dir.y, -pal.dir.x * sy + pal.dir.z * cy);
    const px = (this.height * this.renderer.getPixelRatio()) / H;
    u.uPx.value = px;
    const wrap = (v: number, b: number) => ((v % b) + b) % b;
    u.uDrift.value.copy(this.focus);
    u.uFlow.value.set(
      wrap(this.focus.x + this.time * 0.9, BOX.x), wrap(this.focus.y + this.time * 1.3, BOX.y), wrap(this.focus.z, BOX.z),
    );

    const cliff = nextCliff(this.focus.z - (frame ? 40 : 50));
    if (cliff !== this.cliff) this.placeCliff(cliff);
    if (frame) this.thinTrees(frame.poses, sy, cy, sp / cp, realDt);
    this.fillDecor();
    // A shadow reaches this far across the picture and up it, for every metre of height.
    const sun = u.uSunDir.value, shX = -sun.x / sun.y, shZ = -sun.z / sun.y;
    const shAcross = shX * cy - shZ * sy, shUp = -SLOPE * shZ * cp - (shX * sy + shZ * cy) * sp, { focus } = this;
    // The hill bends down whatever is behind it, so what is over the picture may come into it.
    const top = hill.isOn ? Infinity : cam.top;
    const sight: Sight = {
      sees(x, y, z, reach, height) {
        const dx = x - focus.x, dz = z - focus.z, across = dx * cy - dz * sy, up = (y - focus.y) * cp - (dx * sy + dz * cy) * sp;
        const r = reach + 1.2, side = shAcross * height, rise = shUp * height;
        return across + r + Math.max(0, side) > cam.left && across - r + Math.min(0, side) < cam.right
          && up + r + Math.max(0, rise) > cam.bottom && up - r + Math.min(0, rise) < top;
      },
    };
    for (const herd of [...this.packs, ...this.beside, this.zoneFlags]) herd.show(sight);
    this.lightAir(p, sy, cy, sp, cp);
    if (this.veil.visible) {
      this.renderer.setRenderTarget(this.air);
      this.renderer.render(this.airScene, cam);
      this.renderer.setRenderTarget(null);
    }
    this.renderer.render(this.scene, cam);
  }

  /** World position to CSS pixels. */
  toScreen(x: number, y: number, z: number, out: { x: number; y: number }) {
    this.v.set(x, y, z).project(this.camera);
    out.x = (this.v.x * 0.5 + 0.5) * this.width;
    out.y = (0.5 - this.v.y * 0.5) * this.height;
  }
}

/**
 * Ranges of flat peaks, each with a lit side, a dark side and, up high, a snow cap. The ones
 * below the horizon go down into the valley, each hiding the misty feet of the one behind.
 */
function mountainGeometry() {
  const r = mulberry(21);
  const pos: number[] = [], peak: number[] = [];
  // How many, how high, how much that varies, half their width, where they end and where their mist does.
  const ranges: [count: number, base: number, vary: number, half: number, foot: number, mist: number][] = [
    [18, 4.4, 2.6, 5.6, -4, -2.4], [22, 2.7, 1.9, 4.2, -4, -2.4], [32, 1.2, 1.2, 2.9, -4, -2.4],
    [26, -1.1, 1.5, 7, -8, -5.6], [22, -3.9, 1.8, 9, -12, -9], [18, -7.4, 2.2, 12, -18, -14], [16, -12.5, 2.6, 15, -30, -22],
  ];
  ranges.forEach(([n, base, vary, half, foot, mist], layer) => {
    const tri = (cx: number, tone: number, ...p: number[]) => {
      for (let i = 0; i < 6; i += 2) {
        pos.push(p[i], p[i + 1], 0);
        peak.push(cx, layer, tone, mist);
      }
    };
    for (let i = 0; i < n; i++) {
      const cx = ((i + 0.2 + r() * 0.6) / n) * glsl.RANGES_WIDE;
      const h = base + r() * vary, w = half * (0.8 + r() * 0.5), lean = (r() - 0.5) * 1.2;
      const wide = layer < 3 ? w * (1 - foot / h) : w * 1.25, L = -wide, R = wide, kink = lean + (r() - 0.3) * w * 0.35;
      tri(cx, 1, L, foot, lean, h, kink, foot);
      tri(cx, 0, kink, foot, lean, h, R, foot);
      if (layer > 1) continue;
      const c = 0.3 + r() * 0.14;
      const at = (x: number, t: number) => lean + (x - lean) * t * (h / (h - foot));
      const yl = h - h * c, yr = h - h * c * 0.8, ym = h - h * c * 1.35;
      const xl = at(L, c), xr = at(R, c * 0.8), xm = at(kink, c * 1.35);
      tri(cx, 2, xl, yl, lean, h, (xl + xm) / 2, (yl + ym) / 2 + h * 0.08);
      tri(cx, 2, (xl + xm) / 2, (yl + ym) / 2 + h * 0.08, lean, h, xm, ym);
      tri(cx, 1, xm, ym, lean, h, (xm + xr) / 2, (ym + yr) / 2 + h * 0.1);
      tri(cx, 1, (xm + xr) / 2, (ym + yr) / 2 + h * 0.1, lean, h, xr, yr);
    }
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('aPeak', new BufferAttribute(new Float32Array(peak), 4));
  return g;
}
