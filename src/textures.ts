// Maps made in code when the page opens: they repeat without a seam, and the shaders read
// them at several sizes. Looking them up costs far less than working out noise per pixel,
// and their smaller versions keep distant snow from shimmering.
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping, RGBAFormat } from 'three';
import { mulberry } from './sim';

const SIZE = 256;

const mod = (a: number, n: number) => ((a % n) + n) % n;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

type Noise = (u: number, v: number) => number;

/** Gradient noise that repeats every nx cells across and ny down. About -0.7 to 0.7. */
function perlin(nx: number, ny: number, seed: number): Noise {
  const rand = mulberry(seed), gx = new Float32Array(nx * ny), gy = new Float32Array(nx * ny);
  for (let i = 0; i < nx * ny; i++) { const a = rand() * Math.PI * 2; gx[i] = Math.cos(a); gy[i] = Math.sin(a); }
  /** u and v go from 0 to 1 over the whole map. */
  return (u, v) => {
    const x = u * nx, y = v * ny, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const i0 = mod(x0, nx), i1 = i0 + 1 === nx ? 0 : i0 + 1, j0 = mod(y0, ny) * nx, j1 = j0 + nx === nx * ny ? 0 : j0 + nx;
    const s = fx * fx * fx * (fx * (fx * 6 - 15) + 10), t = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = gx[j0 + i0] * fx + gy[j0 + i0] * fy, b = gx[j0 + i1] * (fx - 1) + gy[j0 + i1] * fy;
    const c = gx[j1 + i0] * fx + gy[j1 + i0] * (fy - 1), d = gx[j1 + i1] * (fx - 1) + gy[j1 + i1] * (fy - 1);
    return a + (b - a) * s + (c - a + (a - b - c + d) * s) * t;
  };
}

/** Several of them, each twice as fine and half as strong. */
function fbm(nx: number, ny: number, octaves: number, seed: number): Noise {
  const layers = Array.from({ length: octaves }, (_, i) => perlin(nx << i, ny << i, seed + i * 101));
  return (u, v) => {
    let sum = 0;
    for (let i = 0; i < octaves; i++) sum += layers[i](u, v) / (1 << i);
    return sum;
  };
}

/** The whole map, point by point. i is where that point is in the fields already made. */
const field = (at: (u: number, v: number, i: number) => number) => {
  const out = new Float32Array(SIZE * SIZE);
  for (let y = 0, i = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++, i++) out[i] = at(x / SIZE, y / SIZE, i);
  return out;
};

/** Red and green: which way the surface leans. Blue and alpha: whatever is given, from 0 to 1. */
function pack(height: Float32Array, lean: number, blue: Float32Array, alpha: Float32Array) {
  const data = new Uint8Array(SIZE * SIZE * 4), to = (v: number) => Math.round(clamp01(v) * 255);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x, row = y * SIZE;
      const dx = height[row + mod(x + 1, SIZE)] - height[row + mod(x - 1, SIZE)];
      const dy = height[mod(y + 1, SIZE) * SIZE + x] - height[mod(y - 1, SIZE) * SIZE + x];
      data[i * 4] = to(0.5 + dx * lean);
      data[i * 4 + 1] = to(0.5 + dy * lean);
      data[i * 4 + 2] = to(blue[i]);
      data[i * 4 + 3] = to(alpha[i]);
    }
  }
  const map = new DataTexture(data, SIZE, SIZE, RGBAFormat);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}

/** A different grey in every dot, for noise in the shaders. */
export function dotsMap() {
  const rand = mulberry(3), map = new DataTexture(Uint8Array.from({ length: SIZE * SIZE }, () => rand() * 256), SIZE, SIZE, RedFormat);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.magFilter = map.minFilter = LinearFilter;
  map.needsUpdate = true;
  return map;
}

/** Snow: drifts with the ripples the wind leaves on them. Blue is their height, alpha loose grain. */
export function snowMap() {
  const drift = fbm(4, 4, 4, 11), ridges = perlin(7, 26, 41);
  const bendX = field(fbm(3, 3, 2, 57)), bendY = field(fbm(3, 3, 2, 83)), grain = field(fbm(32, 32, 2, 29));
  const base = field((u, v, i) => drift(u + 0.09 * bendX[i], v + 0.09 * bendY[i]));
  const height = field((u, v, i) => {
    // Sharp on one side and soft on the other, and only where the wind gets to them.
    const ripple = 1 - Math.abs(ridges(u + 0.05 * bendY[i], v + 0.12 * bendX[i])) * 2.4;
    return base[i] + 0.14 * ripple * smooth(-0.15, 0.35, base[i]) + 0.05 * grain[i];
  });
  return pack(height, 3.2, base.map((v) => 0.5 + v * 0.72), grain.map((v) => 0.5 + v * 0.6));
}

/**
 * Ice. Blue is how rough it is: polished where the wind has swept it, frosted in patches,
 * scratched by skis and broken along the cracks. Alpha holds the cracks.
 */
export function iceMap() {
  const N = 6, rand = mulberry(5), px: number[] = [], py: number[] = [], tag: number[] = [];
  for (let i = 0; i < N * N; i++) { px.push(rand()); py.push(rand()); tag.push(rand()); }
  const bendX = field(fbm(5, 5, 3, 7)), bendY = field(fbm(5, 5, 3, 19)), fine = field(fbm(24, 24, 2, 37));
  const frost = fbm(4, 4, 4, 23), swell = fbm(5, 5, 2, 61), scratch = perlin(90, 5, 71), worn = perlin(6, 4, 97);
  /** How near the border between two plates is, 1 on it. Not every border has cracked. */
  const cracks = field((u, v, i) => {
    const x = (u + 0.05 * bendX[i]) * N, y = (v + 0.05 * bendY[i]) * N, cx = Math.floor(x), cy = Math.floor(y);
    let near = 9, next = 9, a = 0, b = 0;
    for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      const n = mod(cy + j, N) * N + mod(cx + k, N), dx = cx + k + px[n] - x, dy = cy + j + py[n] - y, d = Math.sqrt(dx * dx + dy * dy);
      if (d < near) { next = near; b = a; near = d; a = tag[n]; } else if (d < next) { next = d; b = tag[n]; }
    }
    return ((a + b) % 1 < 0.62 ? 1 : 0.18) * (1 - smooth(0.012, 0.075, next - near));
  });
  const rough = field((u, v, i) => {
    const lines = smooth(0.3, 0.52, Math.abs(scratch(u + 0.02 * bendX[i], v))) * smooth(-0.05, 0.3, worn(u, v));
    return 0.1 + 0.8 * smooth(-0.02, 0.5, frost(u, v)) + 0.36 * lines + 0.5 * cracks[i] + 0.08 * fine[i];
  });
  const height = field((u, v, i) => 0.5 * swell(u, v) + 0.22 * rough[i] * fine[i] - 0.12 * cracks[i]);
  return pack(height, 4, rough, cracks);
}
