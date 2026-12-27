import { Color, ColorManagement, Vector3 } from 'three';

// Colours are authored and output in display space, so what is written here is
// what appears on screen.
ColorManagement.enabled = false;

const COLOR_KEYS = [
  'skyTop', 'skyLow', 'sun', 'mtnFar', 'mtnNear', 'snowLit', 'snowShade',
  'shadow', 'haze', 'mist', 'light', 'shade', 'depth', 'ink',
] as const;
type ColorKey = (typeof COLOR_KEYS)[number];

const NUMBER_KEYS = ['shafts', 'night', 'sunX', 'sunY', 'sunSize'] as const;
type NumberKey = (typeof NUMBER_KEYS)[number];

export type Palette = Record<ColorKey, Color> & Record<NumberKey, number> & {
  name: string;
  /** Light direction in camera terms: x to the right, y up, z towards the viewer. */
  dir: Vector3;
};

type Source = Record<ColorKey, string> & Record<NumberKey, number> & { name: string; dir: number[] };

const make = (p: Source): Palette => {
  const out: any = { name: p.name, dir: new Vector3(...p.dir).normalize() };
  for (const k of COLOR_KEYS) out[k] = new Color(p[k]);
  for (const k of NUMBER_KEYS) out[k] = p[k];
  return out;
};

/**
 * snowLit/snowShade colour the slope, light/shade tint everything standing on it,
 * shafts is how much the light shows in the air, depth tints the bottom of the screen, mist the very top while riding, and ink is
 * the interface colour.
 */
export const PALETTES: Palette[] = [
  make({
    name: 'Amanecer',
    skyTop: '#6fa9c9', skyLow: '#ffd9b0', sun: '#fff3d6', mtnFar: '#e9b9a6', mtnNear: '#7f9fb9',
    snowLit: '#fff0de', snowShade: '#9fc6e2', shadow: '#7ea3c6', haze: '#ffd5b3', mist: '#ffdcc0',
    light: '#fff0dc', shade: '#8fa9c8', depth: '#cfe3ee', ink: '#1d3a52',
    shafts: 0.9, night: 0, sunX: 3.2, sunY: 1.5, sunSize: 0.95, dir: [-0.85, 0.66, 0.55],
  }),
  make({
    name: 'Día',
    skyTop: '#2f9fd4', skyLow: '#c9f0f2', sun: '#ffffff', mtnFar: '#a5dbe6', mtnNear: '#4c9fc0',
    snowLit: '#fbffff', snowShade: '#a4d6ea', shadow: '#62afd4', haze: '#d6f4f5', mist: '#bfe9f4',
    light: '#ffffff', shade: '#86b3d2', depth: '#b9e6f0', ink: '#0f3d5c',
    shafts: 0.5, night: 0, sunX: 1.2, sunY: 4.6, sunSize: 0.7, dir: [-0.55, 0.95, 0.5],
  }),
  make({
    name: 'Atardecer',
    skyTop: '#ee7f68', skyLow: '#ffd07c', sun: '#fff6cf', mtnFar: '#d9695c', mtnNear: '#7d3f58',
    snowLit: '#ffd2a1', snowShade: '#dd8078', shadow: '#a4525f', haze: '#ffb06a', mist: '#ffbd72',
    light: '#ffe0ad', shade: '#a56a72', depth: '#c9696f', ink: '#4a1f30',
    shafts: 1, night: 0.12, sunX: -3.4, sunY: 1.1, sunSize: 1.25, dir: [0.95, 0.55, 0.3],
  }),
  make({
    name: 'Aurora',
    skyTop: '#06162b', skyLow: '#1f7078', sun: '#eafff4', mtnFar: '#2b6f7d', mtnNear: '#123c55',
    snowLit: '#7fcfd0', snowShade: '#2a6a8c', shadow: '#174b6b', haze: '#2d8488', mist: '#0c2f4d',
    light: '#a8e6dc', shade: '#2b5a7c', depth: '#123f63', ink: '#eafcf6',
    shafts: 0.4, night: 1, sunX: 3.6, sunY: 4.2, sunSize: 0.45, dir: [0.7, 0.85, 0.45],
  }),
];

export const STAGE_LEN = 380;
const FADE = 0.3;

/** Mix of the palettes around distance s, written into out. Returns the stage index. */
export function samplePalette(s: number, out: Palette): number {
  const f = Math.max(0, s) / STAGE_LEN;
  const stage = Math.floor(f);
  const raw = (f - stage - (1 - FADE)) / FADE;
  const t = raw <= 0 ? 0 : raw * raw * (3 - 2 * raw);
  const a = PALETTES[stage % PALETTES.length];
  const b = PALETTES[(stage + 1) % PALETTES.length];
  for (const k of COLOR_KEYS) out[k].lerpColors(a[k], b[k], t);
  for (const k of NUMBER_KEYS) out[k] = a[k] + (b[k] - a[k]) * t;
  out.dir.copy(a.dir).lerp(b.dir, t).normalize();
  return stage;
}

export const blankPalette = () => make({
  name: '', skyTop: '#000', skyLow: '#000', sun: '#000', mtnFar: '#000', mtnNear: '#000', snowLit: '#000',
  snowShade: '#000', shadow: '#000', haze: '#000', mist: '#000', light: '#000', shade: '#000', depth: '#000', ink: '#000',
  shafts: 0, night: 0, sunX: 0, sunY: 0, sunSize: 0, dir: [0, 1, 0],
});
