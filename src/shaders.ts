import { BEND, CLIFF_RISE, CLIFF_SIDE, EDGE, HALF_WIDTH, SIGN_EVERY, SLOPE } from './sim';

const f = (n: number) => n.toFixed(4);

/** Control points of the piste sent to the shaders: enough for all the snow in view. */
export const KNOTS = 22;

/** Same terrain as groundY() in sim.ts, plus the banks outside the piste. */
export const GROUND_GLSL = /* glsl */ `
uniform vec4 uBanks; // bank rise at -x, at +x, where the far bank rolls over, on which side
uniform vec4 uCliff; // s of the edge, drop, and the part of the piste it takes
float lipY(float off, float s) {
  float u = 1.0 - (uCliff.x - s) / ${f(CLIFF_RISE)};
  if (s >= uCliff.x || u <= 0.0) return 0.0;
  return uCliff.y * u * u * smoothstep(-1.0, 0.0, min(off - uCliff.z, uCliff.w - off) / ${f(CLIFF_SIDE)});
}
uniform float uKnots[${KNOTS}];
uniform float uKnotAt; // index of the first one
float centerX(float s) {
  float at = clamp(s / ${f(BEND)} - uKnotAt, 1.0, ${f(KNOTS - 3)}), t = fract(at), u = 1.0 - t;
  int k = int(at);
  return (u * u * u * uKnots[k - 1] + (3.0 * t * t * t - 6.0 * t * t + 4.0) * uKnots[k]
    + (3.0 * u * u * u - 6.0 * u * u + 4.0) * uKnots[k + 1] + t * t * t * uKnots[k + 2]) / 6.0;
}
float bankY(float off) {
  float e = max(abs(off) - ${f(HALF_WIDTH)}, 0.0);
  float roll = uBanks.w * off > 0.0 ? max(e - uBanks.z, 0.0) : 0.0;
  return (off < 0.0 ? uBanks.x : uBanks.y) * e * e / (e + 5.0) - 0.16 * roll * roll;
}
float groundY(vec2 p) {
  return -${f(SLOPE)} * p.y + 1.1 * sin(p.y * 0.052) + 0.32 * sin(p.y * 0.13 + p.x * 0.11)
    + 0.24 * sin(p.x * 0.31 - p.y * 0.045) + bankY(p.x - centerX(p.y)) + lipY(p.x - centerX(p.y), p.y);
}`;

/**
 * On the start and end screens the hill curves away behind the skier, which opens
 * the sky at the top. During a run the ridge flattens out and the slope goes on.
 */
const BEND_GLSL = /* glsl */ `
uniform vec3 uFocus;
uniform vec2 uAway;
uniform vec4 uBend; // start, strength, haze distance, crest
float awayFrom(vec3 w) { return dot(w.xz - uFocus.xz, uAway); }
vec3 bend(vec3 w) {
  float d = max(awayFrom(w) - uBend.x, 0.0);
  float past = max(d - uBend.w, 0.0); // beyond the crest, drop out of sight quickly
  w.y -= uBend.y * d * d + 2.2 * uBend.y * past * past;
  return w;
}
uniform float uRidge;
uniform vec2 uFog; // seen from the side: where the slope dissolves into the mist
// lift: how much the snow is raised here, so that the edge of a cliff does not stick out of the mist.
float hazeOn(vec3 w, float lift) {
  float a = awayFrom(w) + step(uFog.x, uFog.y) * 1.4 * lift;
  return max(uRidge * smoothstep(uBend.x, uBend.x + uBend.z, a), 2.0 * smoothstep(uFog.x, uFog.y, a) * step(uFog.x, uFog.y));
}
float hazeAt(vec3 w) { return hazeOn(w, 0.0); }`;

const WORLD_GLSL = /* glsl */ `
#ifdef SWAY
  varying float vGhost; // 1: something behind this tree has to be seen
#endif
uniform float uTime;
uniform vec4 uShake; // x, z, start time, strength of the last grazed object
uniform vec4 uBrush[2]; // flags just touched: x, z, time, side
uniform vec2 uJoy; // cheering after a trick, how lively people may move
#ifdef CROWD
float lot(vec3 o) { return fract(sin(dot(floor(mod(o.xz, 61.0) * 5.0), vec2(12.9898, 78.233))) * 43758.5); }
#endif
vec4 toWorld(vec3 p, out vec3 origin) {
  #ifdef FLAG
    vec2 at = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xz;
    vec2 gap = at - uFocus.xz;
    // Fabric between the poles ripples, harder in the wake of the skier.
    float wake = 1.0 + 1.6 * exp(-dot(gap, gap) * 0.02);
    p.z += aCol.g * (0.2 - p.x * p.x) * sin(uTime * 6.0 + p.x * 7.0 + at.y) * 0.32 * wake;
  #endif
  #ifdef CROWD
    vec3 home = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
    float mine = lot(home), beat = uTime * (6.5 + 3.0 * mine) + mine * 40.0;
    float near = abs(home.z - uFocus.z - 2.0);
    float cheer = max(smoothstep(12.0 + 3.0 * mine, 5.0, near), uJoy.x * smoothstep(30.0, 16.0, near));
    if (aCol.b > 0.5 && aCol.r > 1.5 && mine < 0.55) p = vec3(0.24, 1.05, 0.0); // no flag for this one
    if (aCol.r > 1.5 && aCol.g != 0.0) {
      float up = mix(0.18 + 0.1 * sin(uTime * 1.3 + mine * 30.0), 2.5 + 0.4 * sin(beat + aCol.g) * uJoy.y, cheer);
      // Some wave with one arm only.
      if (aCol.g < 0.0 && fract(mine * 7.0) < 0.3) up = min(up, 0.5);
      float cs = cos(up * aCol.g), sn = sin(up * aCol.g);
      vec2 q = p.xy - vec2(aCol.g * 0.2, 1.07);
      p.xy = vec2(cs * q.x - sn * q.y, sn * q.x + cs * q.y) + vec2(aCol.g * 0.2, 1.07);
    }
    p.x += p.y * 0.035 * sin(uTime * 1.1 + mine * 50.0) * uJoy.y;
    p.y += cheer * uJoy.y * 0.34 * abs(sin(beat * 0.75));
  #endif
  #ifdef JOLLY
    // Snowmen dance on the spot: nothing solid does.
    float beat = uTime * 5.0 + instanceMatrix[3].z * 1.7;
    p.y *= 1.0 + 0.045 * uJoy.y * sin(beat);
    p.x += 0.075 * uJoy.y * p.y * sin(beat * 0.5);
  #endif
  vec4 w = vec4(p, 1.0);
  #ifdef USE_INSTANCING
    #ifdef SWAY
      vGhost = instanceMatrix[0][3]; // an unused corner of the matrix
      w = vec4((instanceMatrix * w).xyz, 1.0);
    #else
      w = instanceMatrix * w;
    #endif
    origin = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
  #else
    origin = modelMatrix[3].xyz;
  #endif
  w = modelMatrix * w;
  #ifdef SWAY
    float h = max(w.y - origin.y, 0.0);
    vGhost *= smoothstep(0.75, 1.15, h); // the foot stays solid: that is what one runs into
    w.x += 0.012 * h * h * sin(uTime * 1.7 + origin.x + origin.z * 0.6);
    vec2 d = origin.xz - uShake.xy;
    float t = uTime - uShake.z;
    if (dot(d, d) < 0.05) w.x += uShake.w * h * 0.11 * exp(-t * 4.0) * sin(t * 26.0);
  #endif
  #ifdef FLAG
    for (int i = 0; i < 2; i++) {
      vec2 d = origin.xz - uBrush[i].xy;
      float t = uTime - uBrush[i].z;
      if (dot(d, d) < 0.3) w.x += uBrush[i].w * (w.y - origin.y) * 0.75 * min(t * 18.0, 1.0) * exp(-t * 3.4) * cos(t * 11.0);
    }
  #endif
  return w;
}`;

const TINT_GLSL = /* glsl */ `
uniform vec3 uHaze;
uniform vec3 uDepth;
uniform float uScreenH;
uniform vec3 uMist;
uniform vec2 uMistBand; // where it starts (0..1 of the screen height), strength
uniform vec3 uSkyLow;
vec3 atmosphere(vec3 c, float haze) {
  // Values above 1 only come from the mist: past it there is sky.
  if (haze > 1.99) discard;
  float up = gl_FragCoord.y / uScreenH, low = 1.0 - up;
  c = mix(c, uDepth, 0.3 * low * low);
  c = mix(c, uHaze, min(haze, 1.0) * 0.72);
  c = mix(c, uSkyLow, clamp(haze - 1.0, 0.0, 1.0));
  return mix(c, uMist, uMistBand.y * smoothstep(uMistBand.x, 1.0, up));
}`;

/** Colours decided per instance: gates alternate, people dress as they like. */
const COLOR_GLSL = /* glsl */ `
vec4 paint(vec4 col, vec3 origin) {
  #ifdef FLAG
    vec3 c = aTint > 1.5 ? vec3(1.0, 0.45, 0.06) : aTint < 0.5 ? vec3(0.93, 0.17, 0.16) : vec3(0.09, 0.33, 0.86);
    return vec4(c * (0.82 + 0.18 * col.g), 0.45);
  #endif
  #ifdef CROWD
    if (col.r > 1.5) {
      float k = fract(lot(origin) * 13.0 + col.r * 0.37);
      if (col.r > 3.5) return vec4(mix(vec3(0.17, 0.25, 0.36), vec3(0.36, 0.28, 0.27), step(0.5, k)), 0.0);
      vec3 c = k < 0.17 ? vec3(0.86, 0.29, 0.42) : k < 0.34 ? vec3(0.2, 0.6, 0.58) : k < 0.5 ? vec3(0.53, 0.38, 0.72)
        : k < 0.67 ? vec3(0.97, 0.7, 0.22) : k < 0.84 ? vec3(0.27, 0.5, 0.8) : vec3(0.95, 0.5, 0.26);
      return vec4(c, 0.12);
    }
  #endif
  return col;
}`;

export const objectVertex = /* glsl */ `
attribute vec4 aCol; // rgb + glow
#ifdef FLAG
  attribute float aTint;
#endif
#ifdef MAP
  varying vec2 vMap;
#endif
#ifdef DRAPE
  ${GROUND_GLSL}
#endif
varying vec3 vCol;
varying vec3 vN;
varying float vGlow;
varying float vHaze;
varying vec2 vGlowPos;
${BEND_GLSL}
${WORLD_GLSL}
${COLOR_GLSL}
void main() {
  #ifdef MAP
    vMap = uv;
  #endif
  vec3 origin;
  vec4 w = toWorld(position, origin);
  vec3 n = normal;
  #ifdef SPIN
    float turn = uTime * 2.6 + origin.z * 0.5, cs = cos(turn), sn = sin(turn);
    vec2 arm = mat2(cs, -sn, sn, cs) * position.xz;
    w.xyz = origin + vec3(arm.x, position.y + 0.12 * sin(turn * 1.3), arm.y);
    n.xz = mat2(cs, -sn, sn, cs) * n.xz;
  #endif
  #ifdef USE_INSTANCING
    n = mat3(instanceMatrix) * n;
    float tone = fract(sin(dot(floor(origin.xz * 4.0), vec2(1.27, 3.11))) * 43.7);
  #else
    float tone = 0.5;
  #endif
  vN = mat3(modelMatrix) * n;
  #ifdef DRAPE
    w.y = groundY(w.xz) + 0.055 + position.y;
    vN = vec3(0.0, 1.0, 0.35);
  #endif
  vec4 col = paint(aCol, origin);
  vCol = col.rgb;
  #ifdef SWAY
    vCol *= 0.86 + 0.28 * tone;
  #endif
  vGlow = col.a;
  vHaze = hazeAt(w.xyz);
  vGlowPos = w.xz - uFocus.xz;
  gl_Position = projectionMatrix * viewMatrix * vec4(bend(w.xyz), 1.0);
  #ifdef DRAPE
    gl_Position.z -= 0.0012;
  #endif
}`;

export const objectFragment = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uLight;
uniform vec3 uShade;
uniform float uNight;
uniform vec3 uLamp; // skier position relative to focus (xz), strength
uniform float uDot; // pixels of the screen per dot
#ifdef MAP
  uniform sampler2D uMap;
  varying vec2 vMap;
#endif
varying vec3 vCol;
varying vec3 vN;
varying float vGlow;
varying float vHaze;
varying vec2 vGlowPos;
${TINT_GLSL}
#ifdef SWAY
  varying float vGhost;
#endif
#ifdef FADE
  uniform float uFade; // 0: solid, 1: gone
#endif
void main() {
  #ifdef FADE
    if (uFade > 0.02) {
      vec2 at = mod(floor(gl_FragCoord.xy / uDot), 4.0), low = mod(at, 2.0), high = floor(at / 2.0);
      float turn = 4.0 * (2.0 * abs(low.x - low.y) + low.y) + 2.0 * abs(high.x - high.y) + high.y;
      if ((turn + 0.5) / 16.0 < uFade) discard;
    }
  #endif
  #ifdef SWAY
    // A fine mesh instead of transparency: no sorting, and the shape stays readable.
    if (vGhost > 0.02) {
      vec2 cell = mod(floor(gl_FragCoord.xy / uDot), 4.0);
      vec2 half2 = mod(cell, 2.0);
      float order = (4.0 * abs(half2.x - half2.y) + 2.0 * half2.y + abs(floor(cell.x / 2.0) - floor(cell.y / 2.0)) + 0.5) / 8.0;
      if (order < vGhost * 0.5) discard;
    }
  #endif
  float l = dot(normalize(vN), uSunDir);
  vec3 base = vCol;
  #ifdef MAP
    base *= texture2D(uMap, vMap).rgb;
  #endif
  vec3 c = base * mix(uShade, uLight, smoothstep(-0.3, 0.6, l)) * 1.06;
  vec2 q = vGlowPos - uLamp.xy - vec2(0.0, 5.5);
  c += base * vec3(1.0, 0.86, 0.6) * uLamp.z * 0.55 * exp(-dot(q, q) * 0.03);
  c = mix(c, base, vGlow * (0.45 + 0.55 * uNight));
  gl_FragColor = vec4(atmosphere(c, max(vHaze * (1.0 - 0.6 * vGlow), 2.0 * (vHaze - 1.0))), 1.0);
}`;

/** Flattens any object onto the terrain, away from the sun. */
export const shadowVertex = /* glsl */ `
attribute vec4 aCol;
varying float vHaze;
uniform vec3 uSunDir;
${GROUND_GLSL}
${BEND_GLSL}
${WORLD_GLSL}
void main() {
  vec3 origin;
  vec3 w = toWorld(position, origin).xyz;
  float h = max(w.y - groundY(w.xz), 0.0);
  w.xz -= uSunDir.xz / uSunDir.y * h;
  w.y = groundY(w.xz) + 0.06;
  vHaze = hazeOn(w, lipY(w.x - centerX(w.z), w.z));
  gl_Position = projectionMatrix * viewMatrix * vec4(bend(w), 1.0);
  gl_Position.z -= 0.0022;
}`;

export const shadowFragment = /* glsl */ `
uniform vec3 uShadow;
varying float vHaze;
${TINT_GLSL}
void main() { gl_FragColor = vec4(atmosphere(uShadow, vHaze), 0.62 * (1.0 - vHaze * 0.8)); }`;

export const groundVertex = /* glsl */ `
uniform vec4 uGrid; // cell size, snapped origin x/z
varying vec3 vRel;
varying vec2 vTex;
varying float vOff;
varying float vHaze;
varying float vPast; // metres past the edge of the cliff
${GROUND_GLSL}
${BEND_GLSL}
float hash(vec2 p) {
  p = mod(p, 512.0);
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
void main() {
  vec2 id = position.xz + uGrid.yz;
  float a = hash(id), b = hash(id + 91.7), c = hash(id + 37.3);
  vec2 p = (id + 0.55 * (vec2(a, b) - 0.5)) * uGrid.x;
  // Two rows of the grid move to the cliff: one on the edge and one at its foot.
  float row = id.y - floor(uCliff.x / uGrid.x);
  if (row == 0.0) p.y = uCliff.x - 0.01;
  if (row == 1.0) p.y = uCliff.x + 0.13;
  vPast = p.y - uCliff.x;
  vOff = p.x - centerX(p.y);
  float rough = mix(0.075, 0.5, smoothstep(${f(HALF_WIDTH - 0.8)}, ${f(HALF_WIDTH + 2.5)}, abs(vOff)));
  vec3 w = vec3(p.x, groundY(p) + (c - 0.5) * rough, p.y);
  vRel = w - uFocus;
  vTex = p;
  vHaze = hazeOn(w, lipY(vOff, p.y));
  gl_Position = projectionMatrix * viewMatrix * vec4(bend(w), 1.0);
}`;

export const groundFragment = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSnowLit;
uniform vec3 uSnowShade;
uniform vec3 uSunCol;
uniform float uNight;
uniform float uTime;
uniform vec3 uLamp;
uniform float uBest; // the player's longest run, 0 when there is none
uniform float uGoal; // the finish of a race between friends, 0 when there is none
varying vec3 vRel;
varying vec2 vTex;
varying float vOff;
varying float vHaze;
varying float vPast;
uniform vec4 uCliff;
uniform vec4 uZone; // the way over the cliff: x at the edge, lean, half width, where it ends
${TINT_GLSL}
float hash2(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), u = fract(p);
  u = u * u * (3.0 - 2.0 * u);
  return mix(mix(hash2(i), hash2(i + vec2(1, 0)), u.x), mix(hash2(i + vec2(0, 1)), hash2(i + 1.0), u.x), u.y);
}
void main() {
  vec3 n = normalize(cross(dFdx(vRel), dFdy(vRel)));
  if (n.y < 0.0) n = -n;
  float flat0 = dot(normalize(vec3(0.0, 1.0, ${f(SLOPE)})), uSunDir);
  float l = clamp(0.86 + (dot(n, uSunDir) - flat0) * 2.8, 0.0, 1.0);
  // Wind-packed streaks running downhill: they are what makes the speed readable.
  float streak = noise(vec2(vTex.x * 1.5 + vTex.y * 0.05, vTex.y * 0.14)) * 0.6
    + noise(vec2(vTex.x * 4.2, vTex.y * 0.4)) * 0.4;
  l -= smoothstep(0.52, 0.8, streak) * 0.2;
  l -= smoothstep(${f(HALF_WIDTH - 0.9)}, ${f(HALF_WIDTH + 0.6)}, abs(vOff)) * 0.12;
  vec3 c = mix(uSnowShade, uSnowLit, clamp(l, 0.0, 1.0));
  // Dye on the snow, as on race courses: both edges, every 100 m, and the player's own best.
  float side = abs(vOff);
  float dye = smoothstep(0.13, 0.05, abs(side - ${f(EDGE + 0.12)})) * 0.75;
  float across = step(50.0, vTex.y) * smoothstep(${f(EDGE + 0.1)}, ${f(EDGE)}, side);
  dye = max(dye, across * smoothstep(0.2, 0.1, abs(mod(vTex.y + ${f(SIGN_EVERY / 2)}, ${f(SIGN_EVERY)}) - ${f(SIGN_EVERY / 2)})) * 0.85);
  c = mix(c, mix(vec3(0.16, 0.42, 0.88), vec3(0.45, 0.85, 1.0), uNight), dye * (0.62 + 0.25 * uNight));
  if (uBest > 0.0) c = mix(c, vec3(1.0, 0.7, 0.1), across * smoothstep(0.3, 0.18, abs(vTex.y - uBest)) * 0.9);
  if (uGoal > 0.0 && abs(vTex.y - uGoal) < 0.9) {
    vec2 cell = floor(vec2(vTex.x, vTex.y - uGoal) / 0.6 + 0.5);
    c = mix(c, mix(vec3(0.1, 0.17, 0.26), vec3(1.0), mod(cell.x + cell.y, 2.0)), step(side, ${f(EDGE)}) * 0.92);
  }
  // Cliffs: orange chevrons lead to the edge, and two lines say where to come down.
  if (uCliff.y > 0.0) {
    float d = abs(vTex.x - uZone.x - uZone.y * vPast);
    float part = smoothstep(-1.0, 0.0, min(vOff - uCliff.z, uCliff.w - vOff) / ${f(CLIFF_SIDE)}) * step(side, ${f(HALF_WIDTH + 14)});
    float arrows = step(-15.0, vPast) * step(vPast, -1.4) * step(d, 1.0) * step(fract((vPast + d * 0.9) / 2.8), 0.3);
    float inZone = smoothstep(4.0, 7.0, vPast) * step(vPast, uZone.w);
    float lines = inZone * smoothstep(0.13, 0.06, abs(d - uZone.z));
    float brink = part * smoothstep(-0.55, -0.4, vPast) * step(vPast, 0.0);
    vec3 orange = mix(vec3(0.98, 0.42, 0.08), vec3(1.0, 0.62, 0.25), uNight);
    c = mix(c, orange, max(max(arrows * 0.7, lines * 0.9), brink * step(side, ${f(EDGE)})));
    // Untouched deep snow on both sides of the zone.
    float deep = inZone * smoothstep(uZone.z, uZone.z + 0.5, d) * step(side, ${f(EDGE)});
    c = mix(c, uSnowShade, deep * smoothstep(0.35, 0.65, noise(vTex * vec2(1.1, 0.8))) * 0.55);
    // The foot of the rock lies in its own shade.
    c = mix(c, uSnowShade * 0.86, part * step(0.0, vPast) * exp(-max(vPast - 0.13, 0.0) * 0.55) * 0.75);
    if (vPast > -0.002 && vPast < 0.13 && part > 0.02) {
      vec2 at = vec2(vTex.x * 0.9, vRel.y * 2.6);
      float tone = 0.5 * noise(at) + 0.5 * noise(at * vec2(2.7, 0.6) + 9.0);
      vec3 rock = mix(vec3(0.23, 0.25, 0.32), vec3(0.47, 0.46, 0.5), smoothstep(0.3, 0.7, tone));
      c = rock * mix(uSnowShade, vec3(1.0), 0.45) * (1.0 - 0.35 * uNight);
    }
  }
  // Sparkles
  vec2 g = floor(vTex * 13.0);
  float sp = hash2(g);
  c += uSunCol * step(0.9975, sp) * (0.5 + 0.5 * sin(uTime * 3.0 + sp * 9000.0)) * 0.5;
  // Without a sky in view, the aurora shows as light drifting over the snow.
  if (uNight > 0.02) {
    vec2 a = vTex * vec2(0.09, 0.045);
    float glow = noise(a + vec2(uTime * 0.09, uTime * 0.05)) * noise(a * 2.3 - vec2(uTime * 0.07, 0.0));
    c = mix(c, vec3(0.42, 0.98, 0.72), uNight * smoothstep(0.2, 0.62, glow) * 0.42);
  }
  // Head torch at night
  vec2 q = vRel.xz - uLamp.xy;
  float ahead = max(q.y, 0.0), wide = 0.9 + ahead * 0.34;
  float torch = smoothstep(-0.6, 2.0, q.y) * exp(-ahead * 0.13 - q.x * q.x / (wide * wide));
  c = mix(c, vec3(1.0, 0.93, 0.72), uLamp.z * torch * 0.62);
  gl_FragColor = vec4(atmosphere(c, vHaze), 1.0);
}`;

export const trailVertex = /* glsl */ `
attribute vec4 aTrail; // x, z, alpha, edge
varying float vA;
varying float vEdge;
varying float vHaze;
${GROUND_GLSL}
${BEND_GLSL}
void main() {
  vec3 w = vec3(aTrail.x, groundY(aTrail.xy) + 0.05, aTrail.y);
  vA = aTrail.z;
  vEdge = aTrail.w;
  vHaze = hazeAt(w);
  gl_Position = projectionMatrix * viewMatrix * vec4(bend(w), 1.0);
  gl_Position.z -= 0.0016;
}`;

export const trailFragment = /* glsl */ `
uniform vec3 uShadow;
varying float vA;
varying float vEdge;
varying float vHaze;
${TINT_GLSL}
void main() { gl_FragColor = vec4(atmosphere(uShadow, vHaze), vA * (0.35 + 0.3 * vEdge) * (1.0 - vHaze)); }`;

export const skyVertex = /* glsl */ `
varying vec2 vNdc;
void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.9999, 1.0); }`;

export const skyFragment = /* glsl */ `
uniform vec4 uView; // width, height, horizon ndc y, its slant
uniform vec3 uSkyTop;
uniform vec3 uSkyLow;
uniform vec3 uSunCol;
uniform vec3 uDisc; // x, y, radius above the horizon
uniform float uNight;
uniform float uTime;
uniform float uScroll;
varying vec2 vNdc;
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise1(float x) { float i = floor(x), u = fract(x); u = u * u * (3.0 - 2.0 * u); return mix(hash(vec2(i, 3.0)), hash(vec2(i + 1.0, 3.0)), u); }
void main() {
  vec2 p = vec2(vNdc.x * uView.x, (vNdc.y - uView.z - uView.w * vNdc.x) * uView.y) * 0.5;
  float up = clamp(p.y / 8.0, 0.0, 1.0);
  vec3 c = mix(uSkyLow, uSkyTop, pow(up, 0.75));
  // A sea of clouds fills the valley, for the camera that looks across it.
  for (int i = 0; i < 4; i++) {
    float k = float(i), x = p.x * (0.3 - 0.045 * k) + uScroll * (0.3 + 0.22 * k) + k * 11.0;
    float top = -1.6 - 2.1 * k + 1.1 * noise1(x) + 0.45 * noise1(x * 2.7);
    c = mix(c, mix(uSkyLow, uSkyTop, 0.09 + 0.07 * k), smoothstep(top + 0.05, top - 0.05, p.y) * (0.35 + 0.65 * smoothstep(top - 2.6, top, p.y)));
  }
  float r = length(p - uDisc.xy);
  c += (uSunCol - c) * 0.55 * exp(-r * 0.75) * (1.0 - 0.6 * uNight);
  c = mix(c, uSunCol, smoothstep(uDisc.z + 0.05, uDisc.z - 0.05, r));
  if (uNight > 0.02) {
    vec2 g = floor(p * 3.2);
    float h = hash(g + 40.0);
    vec2 o = fract(p * 3.2) - 0.3 - 0.4 * vec2(hash(g + 7.0), hash(g + 19.0));
    float star = step(0.86, h) * smoothstep(0.16, 0.04, length(o));
    c += star * uNight * (0.6 + 0.4 * sin(uTime * 2.0 + h * 300.0)) * smoothstep(0.5, 3.0, p.y);
    for (int i = 0; i < 2; i++) {
      float k = float(i);
      float x = p.x * (0.22 + 0.1 * k) + uTime * 0.035 + k * 7.0 + uScroll * 0.02;
      float base = 1.6 + 1.5 * k + 1.5 * noise1(x * 1.4) + 0.7 * sin(x * 2.0 + uTime * 0.15);
      float rays = 0.55 + 0.45 * noise1(p.x * 3.4 + k * 20.0 + uTime * 0.5);
      float a = smoothstep(base - 0.7, base + 0.5, p.y) * exp(-(p.y - base) * 0.62) * rays;
      c += mix(vec3(0.28, 0.98, 0.6), vec3(0.2, 0.62, 0.86), clamp((p.y - base) * 0.35 + k * 0.3, 0.0, 1.0)) * a * uNight * 0.62;
    }
  }
  gl_FragColor = vec4(c, 1.0);
}`;

/** Flat peaks drawn in screen space, in metres relative to the horizon. */
export const mountainVertex = /* glsl */ `
attribute vec3 aPeak; // peak centre x, layer 0..2, face tone
uniform vec4 uView;
uniform float uScroll;
varying float vTone;
varying float vLayer;
varying float vY;
void main() {
  float span = 72.0;
  float cx = mod(aPeak.x - uScroll * (0.25 + aPeak.y * 0.35), span) - span * 0.5;
  vec2 p = vec2(cx + position.x, position.y);
  vTone = aPeak.z;
  vLayer = aPeak.y;
  vY = p.y - uView.w * p.x;
  gl_Position = vec4(p.x * 2.0 / uView.x, uView.z + p.y * 2.0 / uView.y, 0.9998 - aPeak.y * 0.0001, 1.0);
}`;

export const mountainFragment = /* glsl */ `
uniform vec3 uMtnFar;
uniform vec3 uMtnNear;
uniform vec3 uSnowLit;
uniform vec3 uSkyLow;
varying float vTone;
varying float vLayer;
varying float vY;
void main() {
  vec3 base = mix(uMtnFar, uMtnNear, vLayer * 0.5);
  vec3 c = vTone > 1.5 ? mix(base, uSnowLit, 0.62) : vTone > 0.5 ? mix(base, uSnowLit, 0.16) : base * 0.93;
  c = mix(uSkyLow, c, smoothstep(-2.4, 2.6 - vLayer * 0.6, vY));
  gl_FragColor = vec4(c, 1.0);
}`;

/** Thin lines of blown snow that only show at speed. */
export const rushVertex = /* glsl */ `
attribute vec3 aEnd; // -1..1 along the line, across it, length
uniform vec3 uFlow;
uniform vec3 uBox;
uniform vec3 uFocus;
uniform float uRush;
varying float vA;
void main() {
  vec3 rel = mod(position - uFlow, uBox) - uBox * 0.5;
  vec3 edge = 1.0 - abs(rel) / (uBox * 0.5);
  float z = rel.z + aEnd.x * aEnd.z * (0.6 + uRush);
  vec3 w = uFocus + vec3(rel.x + aEnd.y * 0.028, 0.5 + (rel.y + 13.0) * 0.16 - ${f(SLOPE)} * z, z);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  vA = smoothstep(0.0, 0.25, min(edge.x, edge.z)) * (0.5 - 0.5 * aEnd.x);
}`;

export const rushFragment = /* glsl */ `
uniform vec3 uShade;
uniform vec3 uSunCol;
uniform float uNight;
uniform float uRush;
varying float vA;
void main() { gl_FragColor = vec4(mix(uShade, uSunCol, max(uNight, 0.25)), vA * min(uRush, 1.0) * 0.6); }`;

/** Falling snow lives in a box around the picture and only partly stays behind when it moves on. */
export const flakeVertex = /* glsl */ `
attribute vec4 aFlake; // size, fall speed, share of the movement it feels, phase
uniform vec3 uDrift; // how far the picture has travelled
uniform vec3 uBox;
uniform vec3 uFocus;
uniform float uPx;
uniform float uTime;
varying float vA;
void main() {
  vec3 at = position - uDrift * aFlake.z;
  at.y -= uTime * aFlake.y;
  at.x += uTime * 0.35 + 0.55 * sin(uTime * 0.8 + aFlake.w);
  vec3 rel = mod(at, uBox) - uBox * 0.5;
  gl_Position = projectionMatrix * viewMatrix * vec4(uFocus + rel, 1.0);
  gl_PointSize = max(aFlake.x * uPx, 1.5);
  vec3 edge = 1.0 - abs(rel) / (uBox * 0.5);
  // The big ones are close by and out of focus.
  vA = smoothstep(0.0, 0.2, min(edge.x, min(edge.y, edge.z))) * mix(0.95, 0.4, smoothstep(0.14, 0.34, aFlake.x));
}`;

export const flakeFragment = /* glsl */ `
uniform vec3 uSunCol;
varying float vA;
void main() {
  float r = length(gl_PointCoord - 0.5);
  gl_FragColor = vec4(mix(uSunCol, vec3(1.0), 0.6), smoothstep(0.5, 0.2, r) * vA);
}`;
