import {
  BoxGeometry, BufferGeometry, Color, ConeGeometry, CylinderGeometry, Euler, ExtrudeGeometry, Float32BufferAttribute,
  IcosahedronGeometry, Matrix4, OctahedronGeometry, Quaternion, Shape, TorusGeometry, Vector2, Vector3,
} from 'three';
import { Kind, RAMP_H, RAMP_LEN, mulberry } from './sim';

type V3 = [number, number, number];

/** Joins coloured primitives into one flat-shaded geometry. */
export class Builder {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];

  /** A numeric colour is a code that paint() in the shader turns into the real one. */
  add(geo: BufferGeometry, color: string | V3, at: V3 = [0, 0, 0], opts: { rot?: V3; scale?: V3; glow?: number } = {}) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.applyMatrix4(new Matrix4().compose(
      new Vector3(...at),
      new Quaternion().setFromEuler(new Euler(...(opts.rot ?? [0, 0, 0]))),
      new Vector3(...(opts.scale ?? [1, 1, 1])),
    ));
    g.computeVertexNormals();
    const p = g.getAttribute('position').array, n = g.getAttribute('normal').array;
    const c = typeof color === 'string' ? new Color(color) : new Color().setRGB(...color);
    for (let i = 0; i < p.length; i += 3) {
      this.pos.push(p[i], p[i + 1], p[i + 2]);
      this.nor.push(n[i], n[i + 1], n[i + 2]);
      this.col.push(c.r, c.g, c.b, opts.glow ?? 0);
    }
    return this;
  }

  /** Something already built, with its colours. */
  join(geo: BufferGeometry, at: V3, rot: V3) {
    const g = geo.clone().applyMatrix4(new Matrix4().compose(new Vector3(...at), new Quaternion().setFromEuler(new Euler(...rot)), new Vector3(1, 1, 1)));
    this.pos.push(...g.getAttribute('position').array);
    this.nor.push(...g.getAttribute('normal').array);
    this.col.push(...g.getAttribute('aCol').array);
    return this;
  }

  /** Free-form triangles, for shapes no primitive covers. */
  tri(color: string, ...pts: V3[]) {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pts.flat(), 3));
    return this.add(g, color);
  }

  build() {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aCol', new Float32BufferAttribute(this.col, 4));
    return g;
  }
}

const shades = new WeakMap<BufferGeometry, BufferGeometry>();
/**
 * The same shape for its shadow. That needs no facets, so the corners that several triangles
 * share are worked out once: a third of the work or less.
 */
export function shadeOf(geo: BufferGeometry) {
  let shade = shades.get(geo);
  if (shade) return shade;
  const p = geo.getAttribute('position').array, c = geo.getAttribute('aCol').array;
  const pos: number[] = [], col: number[] = [], idx: number[] = [], seen = new Map<string, number>();
  for (let i = 0; i * 3 < p.length; i++) {
    const at = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]], code = Array.from(c.slice(i * 4, i * 4 + 4));
    // The colour goes along because some of them are codes that move that part.
    const key = [...at, ...code].map((v) => Math.round(v * 1e3)).join();
    let k = seen.get(key);
    if (k === undefined) {
      seen.set(key, (k = pos.length / 3));
      pos.push(...at);
      col.push(...code);
    }
    idx.push(k);
  }
  shade = new BufferGeometry();
  shade.setAttribute('position', new Float32BufferAttribute(pos, 3));
  shade.setAttribute('aCol', new Float32BufferAttribute(col, 4));
  shade.setIndex(idx);
  shades.set(geo, shade);
  geo.addEventListener('dispose', () => shade.dispose());
  return shade;
}

const box = (w: number, h: number, d: number) => new BoxGeometry(w, h, d);
const cone = (r: number, h: number, n: number) => new ConeGeometry(r, h, n, 1, true);
const tube = (a: number, b: number, h: number, n: number) => new CylinderGeometry(a, b, h, n, 1);
const ball = (r: number, detail = 1) => new IcosahedronGeometry(r, detail);

const SNOW = '#ffffff';

/** Nudges vertices, consistently for shared corners, so nothing looks lathed. */
function rough(g: BufferGeometry, amount: number, seed: number) {
  const src = g.index ? g.toNonIndexed() : g;
  const p = src.getAttribute('position');
  const seen = new Map<string, V3>();
  const r = mulberry(seed);
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(2)},${p.getY(i).toFixed(2)},${p.getZ(i).toFixed(2)}`;
    let o = seen.get(key);
    if (!o) seen.set(key, (o = [(r() - 0.5) * amount, (r() - 0.5) * amount, (r() - 0.5) * amount]));
    p.setXYZ(i, p.getX(i) + o[0], p.getY(i) + o[1], p.getZ(i) + o[2]);
  }
  return src;
}

export function pine() {
  const b = new Builder();
  b.add(tube(0.13, 0.19, 0.8, 5), '#6b4a3a', [0, 0.35, 0]);
  const tiers: [number, number, number, string][] = [
    [1.12, 1.5, 0.5, '#1f6b66'],
    [0.88, 1.35, 1.35, '#277970'],
    [0.6, 1.25, 2.2, '#318a7c'],
  ];
  tiers.forEach(([r, h, y, color], i) => {
    const twist = i * 0.5;
    b.add(rough(cone(r, h, 7), 0.1, 11 + i), color, [0, y + h / 2, 0], { rot: [0, twist, 0] });
    // Snow sits on the upper part of each tier, a touch wider so it reads as a layer.
    const k = i === 2 ? 0.64 : 0.7;
    b.add(rough(cone(r * k * 1.12, h * k, 7), 0.07, 31 + i), SNOW, [0, y + h - (h * k) / 2 + 0.05, 0], { rot: [0, twist + 0.25, 0] });
  });
  return b.build();
}

export function log() {
  const b = new Builder();
  b.add(tube(0.33, 0.36, 3.2, 7), '#8a5a40', [0, 0.32, 0], { rot: [0, 0, Math.PI / 2] });
  for (const side of [-1, 1]) {
    b.add(tube(0.27, 0.27, 0.06, 7), '#e8b98a', [side * 1.61, 0.32, 0], { rot: [0, 0, Math.PI / 2] });
    b.add(tube(0.13, 0.13, 0.07, 6), '#c98f60', [side * 1.63, 0.32, 0], { rot: [0, 0, Math.PI / 2] });
  }
  b.add(tube(0.07, 0.1, 0.5, 5), '#7a4d36', [0.7, 0.62, 0.18], { rot: [0.5, 0, -0.5] });
  b.add(rough(box(2.5, 0.2, 0.46), 0.09, 4), SNOW, [-0.15, 0.66, 0]);
  return b.build();
}

const HAT = '#2b4257', SCARF = '#e4483a';
const hat = (b: Builder, x: number, y: number) => b
  .add(tube(0.36, 0.36, 0.05, 8), HAT, [x, y, 0], { rot: [0.05, 0, 0.1] })
  .add(tube(0.22, 0.24, 0.34, 8), HAT, [x - 0.02, y + 0.18, 0], { rot: [0.05, 0, 0.1] })
  .add(tube(0.245, 0.25, 0.08, 8), SCARF, [x, y + 0.07, 0], { rot: [0.05, 0, 0.1] });

export function snowman() {
  const b = new Builder();
  b.add(ball(0.66, 1), '#fbfdff', [0, 0.52, 0], { glow: 0.3 });
  b.add(ball(0.46, 1), SNOW, [0, 1.28, 0], { glow: 0.3 });
  b.add(ball(0.33, 1), SNOW, [0, 1.86, 0], { glow: 0.3 });
  b.add(tube(0.4, 0.42, 0.16, 9), SCARF, [0, 1.6, 0]);
  b.add(box(0.15, 0.5, 0.08), SCARF, [0.24, 1.33, 0.4], { rot: [-0.2, 0, 0.12] });
  b.add(new ConeGeometry(0.075, 0.42, 5), '#ff8a2b', [0, 1.85, 0.46], { rot: [Math.PI / 2, 0, 0] });
  for (const x of [-0.12, 0.12]) b.add(box(0.07, 0.08, 0.05), '#22303f', [x, 1.98, 0.29]);
  for (const y of [1.18, 1.38]) b.add(box(0.08, 0.08, 0.05), '#22303f', [0, y, 0.45]);
  hat(b, 0, 2.12);
  // Arms up, glad to see you.
  for (const s of [-1, 1]) b.add(tube(0.03, 0.04, 0.8, 4), '#6b4a3a', [s * 0.7, 1.62, 0], { rot: [0, 0, -s * 0.75] });
  return b.build();
}

/** What is left of a snowman, each piece around its own middle: hat, scarf, carrot and arm. */
export const PIECES: (() => BufferGeometry)[] = [
  () => hat(new Builder(), 0, -0.12).build(),
  () => new Builder().add(tube(0.4, 0.42, 0.16, 9), SCARF).add(box(0.15, 0.5, 0.08), SCARF, [0.24, -0.27, 0.4], { rot: [-0.2, 0, 0.12] }).build(),
  () => new Builder().add(new ConeGeometry(0.085, 0.46, 5), '#ff8a2b').build(),
  () => new Builder().add(tube(0.035, 0.045, 0.85, 4), '#6b4a3a').build(),
];

export function ramp() {
  const b = new Builder();
  const w = 1.45, steps = 5;
  const y = (t: number) => RAMP_H * Math.pow(t, 1.35) + 0.03;
  for (let i = 0; i < steps; i++) {
    const t0 = i / steps, t1 = (i + 1) / steps;
    const z0 = t0 * RAMP_LEN, z1 = t1 * RAMP_LEN, y0 = y(t0), y1 = y(t1);
    b.tri(i % 2 ? '#ffffff' : '#ffb52e', [-w, y0, z0], [-w, y1, z1], [w, y1, z1], [-w, y0, z0], [w, y1, z1], [w, y0, z0]);
    for (const s of [-1, 1]) {
      const a: V3 = [s * w, y0, z0], c: V3 = [s * w, y1, z1], d: V3 = [s * w, -0.6, z1], e: V3 = [s * w, -0.6, z0];
      if (s > 0) b.tri('#dbeaf2', a, c, d, a, d, e);
      else b.tri('#dbeaf2', a, d, c, a, e, d);
    }
  }
  const top = y(1);
  b.tri('#e4483a', [-w, -0.6, RAMP_LEN], [w, -0.6, RAMP_LEN], [w, top, RAMP_LEN], [-w, -0.6, RAMP_LEN], [w, top, RAMP_LEN], [-w, top, RAMP_LEN]);
  for (const s of [-1, 1]) {
    b.add(tube(0.045, 0.045, 1.5, 5), '#2b4257', [s * (w + 0.12), top + 0.2, RAMP_LEN - 0.1]);
    b.tri('#e4483a', [s * (w + 0.12), top + 0.95, RAMP_LEN - 0.1], [s * (w + 0.12), top + 0.5, RAMP_LEN - 0.1], [s * (w + 0.12), top + 0.72, RAMP_LEN - 0.8]);
    b.tri('#e4483a', [s * (w + 0.12), top + 0.95, RAMP_LEN - 0.1], [s * (w + 0.12), top + 0.72, RAMP_LEN - 0.8], [s * (w + 0.12), top + 0.5, RAMP_LEN - 0.1]);
  }
  return b.build();
}

export function gem() {
  return new Builder()
    .add(new OctahedronGeometry(0.5, 0), '#ffc02e', [0, 0, 0], { scale: [0.8, 1.15, 0.8], glow: 0.75 })
    .build();
}

/** Giant slalom gate: two poles with a fabric panel. Red or blue is decided per instance. */
export function flag() {
  const b = new Builder();
  for (const x of [-0.42, 0.42]) b.add(tube(0.035, 0.045, 1.75, 5), [2, 0, 0], [x, 0.87, 0]);
  return b.add(new BoxGeometry(0.8, 0.62, 0.03, 4, 1, 1), [2, 1, 0], [0, 1.32, 0]).build();
}

/** Low country fence, 2 m long, made of two rails with snow on them. */
export function fence() {
  const b = new Builder();
  for (const x of [-0.97, 0, 0.97]) {
    b.add(tube(0.075, 0.09, 1.1, 5), '#7a4a35', [x, 0.2, 0]);
    b.add(rough(ball(0.13, 0), 0.03, 3), SNOW, [x, 0.77, 0], { scale: [1, 0.7, 1] });
  }
  b.add(box(2.02, 0.12, 0.07), '#a5623f', [0, 0.56, 0.05]);
  b.add(box(2.02, 0.11, 0.07), '#94553a', [0, 0.27, 0.05]);
  b.add(rough(box(1.9, 0.07, 0.13), 0.03, 4), SNOW, [0, 0.65, 0.05]);
  return b.build();
}

/** Two metres of rail to slide along. The posts go deep: the first one starts down on the snow. */
export function rail() {
  const b = new Builder();
  for (const x of [-0.55, 0.55]) {
    b.add(tube(0.05, 0.06, 1.3, 6), '#33475c', [x, -0.12, 0]);
    b.add(rough(ball(0.19, 0), 0.05, 8), SNOW, [x, 0, 0], { scale: [1.2, 0.6, 1.2] });
  }
  b.add(box(2.03, 0.05, 0.17), '#e4483a', [0, 0.5, 0]);
  b.add(tube(0.085, 0.085, 2.03, 8), '#ffc93a', [0, 0.56, 0], { rot: [0, 0, Math.PI / 2], glow: 0.35 });
  b.add(tube(0.092, 0.092, 0.3, 8), '#ffffff', [0, 0.56, 0], { rot: [0, 0, Math.PI / 2], glow: 0.35 });
  return b.build();
}

/** Rolling snowball, centred on itself. What sticks to it shows the spin. */
export function snowball() {
  const b = new Builder();
  b.add(rough(ball(0.98, 1), 0.16, 12), '#ffffff', [0, 0, 0], { glow: 0.4 });
  const lumps: V3[] = [[0.75, 0.55, 0.2], [-0.6, 0.3, 0.7], [0.1, -0.8, 0.5], [-0.3, 0.75, -0.55], [0.5, -0.3, -0.78], [-0.85, -0.35, -0.25]];
  for (const at of lumps) b.add(ball(0.33, 0), '#5f8fb5', at);
  const twigs: [V3, V3][] = [[[0.3, 0.6, 0.72], [0.9, 0, 0.4]], [[-0.7, -0.5, 0.5], [0.4, 0, 1.2]], [[0.2, -0.2, -1], [1.4, 0.3, 0]]];
  for (const [at, rot] of twigs) b.add(tube(0.045, 0.06, 0.9, 4), '#6b4a3a', at, { rot });
  b.add(cone(0.24, 0.4, 5), '#277970', [0.72, -0.35, 0.62], { rot: [1, 0.4, -0.8] });
  return b.build();
}

/** Snowcat going down the piste, lights on. */
export function snowcat() {
  const b = new Builder();
  for (const x of [-1.02, 1.02]) {
    b.add(box(0.62, 0.5, 3.1), '#25313f', [x, 0.36, 0]);
    b.add(box(0.64, 0.3, 3.5), '#33445a', [x, 0.42, 0]);
    for (const z of [-1.2, -0.4, 0.4, 1.2]) b.add(tube(0.17, 0.17, 0.66, 7), '#8ea0b3', [x, 0.36, z], { rot: [0, 0, Math.PI / 2] });
  }
  b.add(box(1.9, 0.55, 3), '#e4562f', [0, 0.85, 0]);
  b.add(box(1.94, 0.12, 3.04), '#b93c22', [0, 0.62, 0]);
  b.add(box(1.7, 0.95, 1.25), '#e4562f', [0, 1.55, 0.45]);
  b.add(box(1.5, 0.62, 0.06), '#bfeef5', [0, 1.62, 1.09], { glow: 0.55 });
  for (const x of [-0.87, 0.87]) b.add(box(0.05, 0.55, 0.9), '#9adbe6', [x, 1.62, 0.45], { glow: 0.45 });
  b.add(box(1.82, 0.14, 1.4), SNOW, [0, 2.09, 0.42]);
  b.add(tube(0.13, 0.16, 0.22, 7), '#ffb52e', [0.5, 2.26, 0.2], { glow: 1 });
  for (const x of [-0.55, 0.55]) b.add(tube(0.15, 0.15, 0.08, 8), '#fff3c4', [x, 0.98, 1.52], { rot: [Math.PI / 2, 0, 0], glow: 1 });
  b.add(box(2.75, 0.62, 0.12), '#f4b52c', [0, 0.38, 1.95], { rot: [-0.25, 0, 0] });
  b.add(box(2.75, 0.08, 0.14), '#2b4257', [0, 0.08, 1.98]);
  b.add(box(2.7, 0.22, 0.4), '#25313f', [0, 0.18, -1.85]);
  return b.build();
}

const flat = (...pts: V3[]) => {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pts.flat(), 3));
  return g;
};

/** Ice: a fan of triangles that the shader lays on the terrain and paints. */
export function ice() {
  const b = new Builder();
  // Wider than the ice itself: the shader draws its uneven edge.
  const n = 16, rings = [0, 0.45, 0.8, 1.2];
  const at = (ring: number, i: number): V3 => {
    const a = (i / n) * Math.PI * 2, k = rings[ring];
    return [Math.cos(a) * k * 2.5, 0, Math.sin(a) * k * 3.9];
  };
  for (let ring = 0; ring < 3; ring++) {
    for (let i = 0; i < n; i++) {
      const a = at(ring, i), c = at(ring, i + 1), d = at(ring + 1, i), e = at(ring + 1, i + 1);
      if (ring) b.add(flat(a, c, d), SNOW);
      b.add(flat(c, e, d), SNOW);
    }
  }
  return b.build();
}

/**
 * Spectator. Colour codes: 2 coat, 3 hat and flag, 4 trousers. The second number is
 * the side of an arm (0: not an arm); the third marks the small flag only some carry.
 */
export function person() {
  const b = new Builder();
  for (const x of [-0.1, 0.1]) {
    b.add(tube(0.1, 0.09, 0.5, 5), [4, 0, 0], [x, 0.3, 0]);
    b.add(box(0.16, 0.13, 0.28), '#33404f', [x, 0.06, 0.04]);
  }
  b.add(tube(0.19, 0.29, 0.66, 7), [2, 0, 0], [0, 0.82, 0], { scale: [1, 1, 0.8] });
  b.add(tube(0.17, 0.19, 0.12, 7), [3, 0, 0], [0, 1.18, 0]);
  b.add(ball(0.2, 1), '#f0b48c', [0, 1.38, 0]);
  for (const x of [-0.075, 0.075]) b.add(box(0.04, 0.05, 0.03), '#22303f', [x, 1.4, 0.18]);
  b.add(tube(0.12, 0.215, 0.18, 7), [3, 0, 0], [0, 1.53, -0.01]);
  b.add(ball(0.08, 0), '#fff4e2', [0, 1.66, -0.01]);
  for (const s of [-1, 1]) {
    b.add(tube(0.075, 0.065, 0.46, 5), [2, s, 0], [s * 0.24, 0.87, 0]);
    b.add(ball(0.085, 0), [3, s, 0], [s * 0.24, 0.6, 0]);
  }
  b.add(tube(0.018, 0.018, 0.7, 4), [4, 1, 1], [0.24, 0.36, 0]);
  b.add(box(0.03, 0.3, 0.42), [3, 1, 1], [0.24, 0.17, 0.22]);
  return b.build();
}

/** Post and frame of the distance signs. The board itself carries the text. */
export function signPost() {
  const b = new Builder();
  for (const x of [-0.85, 0.85]) b.add(tube(0.06, 0.075, 1.7, 5), '#6b4a3a', [x, 0.8, -0.07]);
  b.add(box(2.5, 1.12, 0.08), '#21435f', [0, 1.3, -0.05]);
  b.add(rough(box(2.6, 0.16, 0.24), 0.06, 9), SNOW, [0, 1.92, -0.04]);
  return b.build();
}

/** One post of an arch, with its lantern. */
export function archPost() {
  const b = new Builder();
  for (let i = 0; i < 6; i++) b.add(tube(0.16, 0.16, 1.06, 7), i % 2 ? '#ffffff' : '#e4483a', [0, 0.4 + i * 1.05, 0]);
  b.add(rough(ball(0.5, 1), 0.12, 3), SNOW, [0, 0, 0], { scale: [1.3, 0.6, 1.3] });
  b.add(box(0.32, 0.42, 0.32), '#ffd873', [0, 6.4, 0], { glow: 1 });
  b.add(cone(0.32, 0.26, 4), '#2b4257', [0, 6.75, 0], { rot: [0, Math.PI / 4, 0] });
  return b.build();
}

/** Hot chocolate stand with a string of lights. */
export function stand() {
  const b = new Builder();
  b.add(box(2.3, 1, 1.1), '#a3603f', [0, 0.5, 0]);
  b.add(box(2.5, 0.1, 1.3), '#eebf90', [0, 1.05, 0]);
  for (const x of [-1.1, 1.1]) for (const z of [-0.5, 0.5]) b.add(tube(0.05, 0.05, 1.5, 4), '#5b3426', [x, 1.7, z]);
  for (let i = 0; i < 6; i++) b.add(box(0.44, 0.09, 1.75), i % 2 ? '#fff4e2' : '#e4483a', [-1.1 + i * 0.44, 2.45, 0.05], { rot: [0.22, 0, 0] });
  b.add(rough(box(2.6, 0.13, 0.9), 0.06, 5), SNOW, [0, 2.6, -0.42], { rot: [0.22, 0, 0] });
  // A mug big enough to read as the sign of the place.
  b.add(tube(0.25, 0.21, 0.42, 8), '#e8432f', [0.55, 1.33, 0.15]);
  b.add(tube(0.21, 0.21, 0.05, 8), '#6b3a28', [0.55, 1.53, 0.15]);
  b.add(box(0.08, 0.24, 0.08), '#e8432f', [0.84, 1.33, 0.15]);
  for (const x of [-0.7, -0.35]) b.add(tube(0.09, 0.08, 0.17, 6), '#fff4e2', [x, 1.18, 0.25]);
  for (let i = 0; i < 6; i++) b.add(ball(0.07, 0), '#ffd873', [-1 + i * 0.4, 2.2 - 0.09 * Math.sin((i / 5) * Math.PI), 0.88], { glow: 1 });
  return b.build();
}

/** A house of the villages, in the colours of its walls and its timber. */
export function cabin(wall: string, beam: string) {
  const b = new Builder();
  b.add(box(3.4, 2.5, 2.8), wall, [0, 0.45, 0]);
  for (const y of [0.35, 0.8, 1.25]) b.add(box(3.5, 0.07, 2.9), beam, [0, y, 0]);
  b.tri(wall, [-1.7, 1.7, 1.4], [1.7, 1.7, 1.4], [0, 3, 1.4], [1.7, 1.7, -1.4], [-1.7, 1.7, -1.4], [0, 3, -1.4]);
  for (const s of [-1, 1]) {
    b.add(box(2.5, 0.12, 3.6), '#5b3426', [s * 1.02, 2.28, 0], { rot: [0, 0, -s * 0.66] });
    b.add(rough(box(2.45, 0.26, 3.55), 0.08, 6), SNOW, [s * 1.0, 2.46, 0], { rot: [0, 0, -s * 0.66] });
  }
  b.add(box(0.5, 1.2, 0.5), '#6d7a8c', [0.9, 2.9, -0.5]);
  b.add(box(0.6, 0.16, 0.6), SNOW, [0.9, 3.55, -0.5]);
  const lit = { glow: 1 }, light = '#ffd873';
  for (const x of [-0.95, 0.95]) {
    b.add(box(0.62, 0.62, 0.08), light, [x, 0.95, 1.42], lit);
    b.add(box(0.76, 0.1, 0.12), SNOW, [x, 0.6, 1.44]);
    b.add(box(0.05, 0.62, 0.1), beam, [x, 0.95, 1.43]);
  }
  b.add(box(0.46, 0.46, 0.08), light, [0, 2.1, 1.42], lit);
  for (const s of [-1, 1]) for (const z of [-0.6, 0.6]) b.add(box(0.08, 0.6, 0.6), light, [s * 1.72, 0.95, z], lit);
  b.add(box(0.7, 1.25, 0.08), '#4b2b20', [0, 0.55, 1.42]);
  b.add(tube(0.17, 0.17, 0.05, 8), '#2f8f5f', [0, 0.95, 1.49], { rot: [Math.PI / 2, 0, 0] });
  b.add(ball(0.05, 0), SCARF, [0, 0.8, 1.53]);
  return b.build();
}

// --- Chairlift. It faces +z, the way it goes. --------------------------------

const STEEL = '#33475c', PAINT = '#e4483a';
/** From the cable down to the seat of a chair, and from there down to the hinge of its bar. */
export const HANG = 2.95, HINGE: V3 = [0, -2.2, -0.34];

/** Two seats hanging from the cable, which is at the origin. */
export function chair() {
  const b = new Builder();
  b.add(box(0.12, 0.2, 0.5), STEEL, [0, 0.02, 0]);
  b.add(tube(0.045, 0.045, 0.75, 5), STEEL, [0, -0.38, -0.12], { rot: [0.3, 0, 0] });
  b.add(box(2.02, 0.09, 0.09), STEEL, [0, -0.76, -0.24]);
  for (const x of [-0.98, 0.98]) {
    b.add(box(0.08, 2.2, 0.08), STEEL, [x, -1.85, -0.3], { rot: [0.04, 0, 0] });
    b.add(box(0.07, 0.07, 0.66), STEEL, [x, -HANG - 0.03, 0.02]);
  }
  b.add(box(1.9, 0.13, 0.62), PAINT, [0, -HANG - 0.02, 0.04]);
  b.add(box(1.9, 0.5, 0.11), PAINT, [0, -HANG + 0.42, -0.36], { rot: [-0.14, 0, 0] });
  b.add(box(1.92, 0.07, 0.14), CREAM, [0, -HANG + 0.7, -0.4]);
  b.add(rough(box(1.7, 0.1, 0.2), 0.05, 3), SNOW, [0, -0.7, -0.24]);
  return b.build();
}

/** The safety bar, around its hinge. It closes in front of whoever sits there. */
export function chairBar() {
  const b = new Builder(), yellow = '#ffc93a';
  for (const x of [-0.92, 0.92]) b.add(box(0.06, 0.06, 0.98), yellow, [x, -0.13, 0.46], { rot: [0.28, 0, 0] });
  return b.add(box(1.9, 0.08, 0.08), yellow, [0, -0.27, 0.93]).build();
}

/** Its cable passes over the origin; the other one comes back at x = BACK. The foot goes well into the snow. */
export const BACK = 3.6;
export function liftTower() {
  const b = new Builder();
  b.add(tube(0.2, 0.42, 28, 8), '#5b7187', [BACK / 2, -13.6, 0]);
  b.add(box(BACK + 1, 0.24, 0.34), PAINT, [BACK / 2, 0.42, 0]);
  b.add(rough(box(BACK + 0.8, 0.13, 0.36), 0.05, 5), SNOW, [BACK / 2, 0.6, 0]);
  for (const x of [0, BACK]) {
    b.add(box(0.1, 0.36, 0.1), STEEL, [x + 0.16, 0.2, 0]);
    b.add(box(0.07, 0.12, 1.3), STEEL, [x + 0.16, 0.06, 0]);
    for (const z of [-0.5, 0, 0.5]) b.add(tube(0.13, 0.13, 0.1, 8), CREAM, [x + 0.05, 0.13, z], { rot: [0, 0, Math.PI / 2] });
  }
  return b.build();
}

/** Where the chairs turn back: a wheel lying at the height of the cable, around the origin, as wide as the two cables are apart. */
export const WHEEL = BACK / 2;
export function liftWheel() {
  const b = new Builder(), flat: V3 = [Math.PI / 2, 0, 0];
  b.add(new TorusGeometry(WHEEL, 0.1, 6, 28), PAINT, [0, 0, 0], { rot: flat });
  b.add(new TorusGeometry(WHEEL - 0.13, 0.06, 5, 28), CREAM, [0, 0.03, 0], { rot: flat });
  for (let i = 0; i < 3; i++) b.add(box(WHEEL * 2 - 0.2, 0.09, 0.13), STEEL, [0, 0, 0], { rot: [0, (i / 3) * Math.PI, 0] });
  return b.add(tube(0.42, 0.42, 0.22, 12), PAINT).build();
}
/** It hangs from a beam, whose mast stands uphill between the two cables: nothing in the way of whoever gets off. */
const ARM = 4.6;
export function liftPost() {
  const b = new Builder();
  b.add(tube(0.22, 0.36, 16, 8), '#5b7187', [0, -7.4, -ARM]);
  b.add(box(0.3, 0.3, ARM + 1.1), PAINT, [0, 0.62, -ARM / 2 - 0.1]);
  b.add(rough(box(0.34, 0.13, ARM + 0.9), 0.05, 5), SNOW, [0, 0.82, -ARM / 2 - 0.1]);
  b.add(box(0.14, 0.14, 2.2), '#5b7187', [0, -0.15, -ARM + 0.8], { rot: [-0.72, 0, 0] });
  return b.add(tube(0.16, 0.16, 0.6, 8), STEEL, [0, 0.3, 0]).build();
}

/** An arrow lying on the snow, pointing down the piste. In pieces, to follow it. */
export function arrow() {
  const b = new Builder(), orange = '#ff8a1f';
  for (const x of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const a = i / 3, c = (i + 1) / 3, at = (k: number, z: number): V3 => [x * k * 0.85, 0, 0.55 - k * 0.8 + z];
      const corners = [at(a, 0), at(c, 0), at(c, -0.5), at(a, -0.5)];
      if (x > 0) b.tri(orange, corners[0], corners[1], corners[2], corners[0], corners[2], corners[3]);
      else b.tri(orange, corners[0], corners[2], corners[1], corners[0], corners[3], corners[2]);
    }
  }
  return b.build();
}

/** A metre of cable. */
export const cable = () => new Builder().add(new BoxGeometry(0.075, 0.075, 1), '#2b3d50').build();

export const OBSTACLES: Record<number, () => BufferGeometry> = {
  [Kind.Pine]: pine, [Kind.Log]: log, [Kind.Fence]: fence, [Kind.Rail]: rail, [Kind.Ball]: snowball, [Kind.Cat]: snowcat,
  [Kind.Snowman]: snowman, [Kind.Ramp]: ramp, [Kind.Gem]: gem, [Kind.Ice]: ice,
};

// --- Skier parts. Origin at the joint each part turns around, facing +z. -----

const PANTS = '#21435f', SKIN = '#f0b48c', CREAM = '#fff4e2';

/** How far down the tail of a scarf goes, in rows of the ribbon that skier.ts draws. */
export const SCARF_ROWS = 10;
export type Ears = 'bear' | 'fox' | 'horns' | 'flaps';
/** band: the part around the head, or the inside of the ears of a furry one. */
export interface Hat { color: string; band: string; top: string; ears?: Ears }
/** rows: the colour of each row of the tail, from the neck to the tip. */
export interface Scarf { color: string; rows: string[]; isFurry?: boolean }
/** A coat of long hair: the chest, and the hem, cuffs and mittens. */
export interface Fur { belly: string; ends: string }

/** What sets one skier apart from another: the jacket, its darker parts, and the hat, scarf and skis. */
export interface Look {
  coat: string; dark: string; trim: string;
  /** Only for clothes that were bought. Without them everything is plain and matches trim. */
  fur?: Fur; hat?: Hat; scarf?: Scarf;
}
/** By number of player in a party. The first one is who skis alone. */
export const LOOKS: Look[] = [
  { coat: '#ffb81f', dark: '#ee9410', trim: '#e8432f' },
  { coat: '#2f7fe6', dark: '#2264bd', trim: '#ffc93a' },
  { coat: '#e23b34', dark: '#b92a2b', trim: '#2b4257' },
  { coat: '#2fa35c', dark: '#238049', trim: '#ff8a3a' },
  { coat: '#8b55d9', dark: '#6d3db8', trim: '#5fe0c8' },
  { coat: '#ff7fb2', dark: '#e65f97', trim: '#7a2f8f' },
  { coat: '#3b4252', dark: '#2a303d', trim: '#ff5a4a' },
  { coat: '#3fd0e0', dark: '#23a9ba', trim: '#f0509a' },
];

export function ski({ trim }: Look) {
  const b = new Builder();
  b.add(box(0.15, 0.045, 1.55), trim, [0, 0.03, 0]);
  b.add(box(0.15, 0.045, 0.34), CREAM, [0, 0.1, 0.92], { rot: [-0.42, 0, 0] });
  b.add(box(0.13, 0.05, 0.3), CREAM, [0, 0.055, -0.45]);
  b.add(box(0.17, 0.17, 0.36), '#f2f4f6', [0, 0.14, 0]);
  return b.build();
}

/** A snowboard: a long oval, flat in the middle and turned up at the tips. */
function plank(wide: number, long: number, thick: number, up: number) {
  const r = wide / 2, z = long / 2 - r, tip = z * 0.62, outline: Vector2[] = [];
  for (const end of [1, -1]) {
    for (let i = 0; i <= 10; i++) {
      const a = (i / 10) * Math.PI;
      outline.push(new Vector2(end * r * Math.cos(a), end * (z + r * Math.sin(a))));
    }
    // More points along the edges, for it to bend there.
    for (const k of [0.8, 0.6, 0.3, 0, -0.3, -0.6, -0.8]) outline.push(new Vector2(-end * r * (0.9 + 0.1 * Math.abs(k)), end * k * z));
  }
  const g = new ExtrudeGeometry(new Shape(outline), { depth: thick, bevelEnabled: false }).rotateX(Math.PI / 2);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const far = Math.abs(p.getZ(i)) - tip;
    if (far > 0) p.setY(i, p.getY(i) + up * (far / (long / 2 - tip)) ** 2);
  }
  return g;
}

/** One board for both feet, which stand across it. */
export const STANCE = 0.27;
export function snowboard({ coat, trim }: Look) {
  const b = new Builder();
  b.add(plank(0.4, 1.84, 0.05, 0.16), trim, [0, 0.055, 0]);
  // A stripe from tip to tip, in the colour of the jacket.
  b.add(plank(0.13, 1.42, 0.014, 0.075), coat, [0, 0.071, 0]);
  for (const s of [-1, 1]) {
    b.add(box(0.34, 0.035, 0.2), '#22374a', [0, 0.085, s * STANCE]);
    b.add(box(0.36, 0.17, 0.17), '#f2f4f6', [0, 0.16, s * STANCE]);
  }
  return b.build();
}

/** Unit-height leg, stretched between boot and hip. */
export function leg() {
  return new Builder()
    .add(tube(0.15, 0.12, 0.55, 6), PANTS, [0, 0.72, 0.02])
    .add(tube(0.125, 0.115, 0.5, 6), '#1a3650', [0, 0.25, 0.02])
    .build();
}

/** A ring of locks of hair hanging from a round part: r at height y, and how far the tips stick out. */
interface Ring { y: number; r: number; n: number; long: number; wide: number; out: number }
/** Adds rings of hair. tint gets the angle of each lock, 0 at the front, and its ring; null leaves it out. */
function shag(b: Builder, rings: Ring[], tint: (angle: number, ring: number) => string | null, at: V3 = [0, 0, 0], opts: { rot?: V3; scale?: V3 } = {}) {
  rings.forEach(({ y, r, n, long, wide, out }, ring) => {
    for (let i = 0; i < n; i++) {
      // Each ring covers the gaps of the one below it.
      const angle = ((i + (ring % 2) / 2) / n) * Math.PI * 2, color = tint(angle > Math.PI ? angle - Math.PI * 2 : angle, ring);
      if (!color) continue;
      const size = long * (0.88 + 0.24 * ((i * 7 + ring * 3) % 5) / 4);
      const lock = new ConeGeometry(wide, size, 4, 1, true).rotateX(Math.PI - out).translate(0, y - size * 0.3, r).rotateY(angle);
      b.add(lock, color, at, opts);
    }
  });
}

export function torso(look: Look) {
  const { trim, scarf } = look, b = new Builder();
  b.add(tube(0.26, 0.3, 0.3, 8), PANTS, [0, 0.06, 0], { scale: [1, 1, 0.8] });
  jacket(b, look);
  // Backpack
  b.add(box(0.4, 0.46, 0.2), '#2f7f86', [0, 0.45, -0.3]);
  b.add(box(0.44, 0.13, 0.17), CREAM, [0, 0.74, -0.3]);
  // Scarf knot
  b.add(tube(0.2, 0.23, 0.15, 8), scarf?.color ?? trim, [0, 0.77, 0]);
  if (scarf?.isFurry) shag(b, [{ y: 0.79, r: 0.21, n: 11, long: 0.2, wide: 0.085, out: 0.75 }, { y: 0.85, r: 0.18, n: 10, long: 0.17, wide: 0.08, out: 1.05 }], () => scarf.color);
  return b.build();
}

function jacket(b: Builder, { coat, dark, fur }: Look) {
  if (fur) {
    const scale: V3 = [1.05, 1, 0.85];
    b.add(tube(0.23, 0.34, 0.66, 10), dark, [0, 0.42, 0], { scale });
    shag(b, [
      { y: 0.16, r: 0.34, n: 13, long: 0.24, wide: 0.1, out: 0.32 },
      { y: 0.31, r: 0.315, n: 12, long: 0.25, wide: 0.1, out: 0.36 },
      { y: 0.46, r: 0.285, n: 11, long: 0.25, wide: 0.1, out: 0.4 },
      { y: 0.61, r: 0.25, n: 10, long: 0.25, wide: 0.1, out: 0.45 },
    ], (angle, ring) => (Math.abs(angle) < 0.62 ? fur.belly : ring === 0 ? fur.ends : ring % 2 ? coat : dark), [0, 0, 0], { scale });
  } else {
    b.add(tube(0.23, 0.33, 0.62, 8), coat, [0, 0.42, 0], { scale: [1.05, 1, 0.82] });
    b.add(tube(0.335, 0.34, 0.09, 8), dark, [0, 0.14, 0], { scale: [1.05, 1, 0.82] });
    b.add(box(0.06, 0.5, 0.04), CREAM, [0, 0.4, 0.24], { rot: [-0.13, 0, 0] });
  }
}

export function head({ trim, hat }: Look) {
  const b = new Builder();
  b.add(ball(0.25, 1), SKIN, [0, 0.24, 0]);
  b.add(box(0.44, 0.15, 0.14), '#1b2f42', [0, 0.27, 0.19]);
  b.add(box(0.36, 0.1, 0.05), '#59d3df', [0, 0.275, 0.265], { glow: 0.35 });
  return headwear(b, hat ?? { color: trim, band: CREAM, top: CREAM }).build();
}

function headwear(b: Builder, hat: Hat) {
  if (hat.ears) return furHat(b, hat, hat.ears);
  const { color, band, top } = hat;
  b.add(tube(0.265, 0.285, 0.13, 9), band, [0, 0.39, -0.01]);
  b.add(tube(0.13, 0.26, 0.2, 9), color, [0, 0.54, -0.02]);
  b.add(tube(0.02, 0.13, 0.09, 9), color, [0, 0.67, -0.03]);
  return b.add(ball(0.11, 0), top, [0, 0.77, -0.04]);
}

/** A furry one, warm down to the cheeks, with the ears of some animal. */
function furHat(b: Builder, { color, band, top }: Hat, ears: Ears) {
  b.add(tube(0.265, 0.285, 0.14, 9), color, [0, 0.4, -0.02]);
  b.add(tube(0.17, 0.265, 0.15, 9), color, [0, 0.54, -0.02]);
  b.add(tube(0.03, 0.17, 0.08, 9), color, [0, 0.65, -0.02]);
  // Nothing over the goggles.
  shag(b, [
    { y: 0.28, r: 0.25, n: 11, long: 0.24, wide: 0.09, out: 0.3 },
    { y: 0.42, r: 0.265, n: 11, long: 0.17, wide: 0.09, out: 0.55 },
    { y: 0.56, r: 0.2, n: 9, long: 0.18, wide: 0.09, out: 0.85 },
    { y: 0.67, r: 0.09, n: 6, long: 0.16, wide: 0.08, out: 1.15 },
  ], (angle, ring) => (ring === 0 && Math.abs(angle) < 1.15 ? null : color), [0, 0, -0.02]);
  for (const s of [-1, 1]) {
    if (ears === 'bear') {
      b.add(ball(0.115, 1), top, [s * 0.21, 0.69, -0.02], { scale: [1, 1, 0.6] });
      b.add(ball(0.065, 1), band, [s * 0.21, 0.69, 0.045], { scale: [1, 1, 0.5] });
    } else if (ears === 'fox') {
      b.add(cone(0.125, 0.32, 4), color, [s * 0.18, 0.74, -0.02], { rot: [0, 0, -s * 0.28], scale: [1, 1, 0.6] });
      b.add(cone(0.07, 0.17, 4), top, [s * 0.21, 0.845, -0.02], { rot: [0, 0, -s * 0.28], scale: [1, 1, 0.65] });
      b.add(cone(0.07, 0.19, 4), band, [s * 0.175, 0.71, 0.05], { rot: [0, 0, -s * 0.28], scale: [1, 1, 0.5] });
    } else if (ears === 'horns') {
      b.add(tube(0.05, 0.075, 0.16, 6), top, [s * 0.24, 0.63, -0.02], { rot: [0, 0, -s * 0.95] });
      b.add(cone(0.05, 0.2, 6), top, [s * 0.32, 0.76, -0.02], { rot: [0, 0, -s * 0.12] });
    } else {
      b.add(box(0.07, 0.34, 0.2), band, [s * 0.275, 0.2, -0.02], { rot: [0, 0, s * 0.1] });
    }
  }
  // The flap at the front, turned up.
  if (ears === 'flaps') b.add(box(0.4, 0.19, 0.07), band, [0, 0.49, 0.23], { rot: [-0.22, 0, 0] }).add(ball(0.05, 0), top, [0, 0.5, 0.28]);
  return b;
}

/** Arm hanging from the shoulder, with a pole in the hand or without. side: -1 left, 1 right. */
export function arm(side: number, { coat, dark, trim, fur }: Look, hasPole = true) {
  const b = new Builder();
  b.add(tube(0.1, 0.085, 0.36, 6), coat, [side * 0.05, -0.16, 0.02], { rot: [0, 0, side * 0.28] });
  b.add(tube(0.085, 0.075, 0.34, 6), dark, [side * 0.11, -0.38, 0.13], { rot: [-0.95, 0, 0] });
  if (fur) {
    const lock = { long: 0.18, wide: 0.075, out: 0.42 };
    shag(b, [{ y: -0.08, r: 0.09, n: 7, ...lock }, { y: 0.06, r: 0.1, n: 7, ...lock }, { y: 0.17, r: 0.08, n: 7, ...lock }], (_, ring) => (ring % 2 ? coat : dark), [side * 0.05, -0.16, 0.02], { rot: [0, 0, side * 0.28] });
    shag(b, [{ y: -0.07, r: 0.08, n: 7, ...lock }, { y: 0.07, r: 0.085, n: 7, ...lock }], (_, ring) => (ring ? coat : fur.ends), [side * 0.11, -0.38, 0.13], { rot: [-0.95, 0, 0] });
  }
  b.add(ball(fur ? 0.1 : 0.09, 0), fur?.ends ?? trim, [side * 0.11, -0.47, 0.28]);
  if (!hasPole) return b.build();
  b.add(tube(0.018, 0.018, 1.05, 4), '#22374a', [side * 0.13, -0.72, -0.02], { rot: [0.95, 0, 0] });
  b.add(tube(0.06, 0.06, 0.02, 6), '#22374a', [side * 0.13, -0.98, -0.38], { rot: [0.95, 0, 0] });
  return b.build();
}

/** One piece of clothing by itself, for its picture in the shop. */
export const WARES = {
  coat(look: Look) {
    const b = new Builder();
    jacket(b, look);
    b.add(tube(0.19, 0.24, 0.14, 8), look.fur ? look.coat : look.dark, [0, 0.76, 0], { scale: [1.05, 1, 0.9] });
    // Sleeves held out, or they would be lost against the body.
    for (const side of [-1, 1]) b.join(arm(side, look, false), [side * 0.25, 0.68, 0], [0.45, 0, side * 0.55]);
    return b.build();
  },
  hat: ({ hat }: Look) => headwear(new Builder(), hat!).build(),
  scarf({ scarf }: Look) {
    const b = new Builder(), { rows, color, isFurry } = scarf!, last = rows.length - 1;
    b.add(new TorusGeometry(0.27, 0.15, 7, 12), color, [0, 0, 0], { rot: [Math.PI / 2 + 0.25, 0, 0], scale: [1.12, 0.85, 1.1] });
    if (isFurry) shag(b, [
      { y: -0.02, r: 0.38, n: 14, long: 0.24, wide: 0.11, out: 0.5 }, { y: 0.1, r: 0.33, n: 13, long: 0.22, wide: 0.11, out: 1 },
    ], () => color, [0, 0, 0], { rot: [0.25, 0, 0] });
    // Both ends hang in front, one longer than the other. A tail gets wider and then closes in.
    for (const [side, long, z] of [[-1, 0.62, 0.3], [1, 0.86, 0.38]]) {
      const turn = side * 0.2, step = long / rows.length;
      rows.forEach((row, i) => {
        const down = 0.06 + (i + 0.5) * step, at: V3 = [side * 0.1 + Math.sin(turn) * down, -Math.cos(turn) * down, z], share = i / last;
        if (!isFurry) b.add(box(0.29, step * 1.02, 0.08), row, at, { rot: [0, 0, turn] });
        else shag(b, [{ y: 0, r: 0.06 + 0.08 * Math.sin(Math.PI * Math.min(1, 0.25 + share * 0.75)), n: 8, long: 0.2, wide: 0.09, out: 0.4 }], () => row, at, { rot: [0, 0, turn] });
      });
      if (!isFurry) for (let k = -1.5; k < 2; k++) {
        const down = 0.1 + long;
        b.add(box(0.045, 0.1, 0.05), rows[last], [side * 0.1 + Math.sin(turn) * down + k * 0.075, -Math.cos(turn) * down + side * k * 0.015, z], { rot: [0, 0, turn] });
      }
    }
    return b.build();
  },
};
