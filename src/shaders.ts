import { BEND, CLIFF_RISE, CLIFF_SIDE, EDGE, HALF_WIDTH, SIGN_EVERY, SLOPE } from './sim';

const f = (n: number) => n.toFixed(4);

/** Control points of the piste sent to the shaders: enough for all the snow in view. */
export const KNOTS = 22;

/** Most lights that glow in the air at the same time, and most that throw a beam. */
export const GLOWS = 12, BEAMS = 3;

/**
 * Where the sun gets through, on the snow and in the air above it: gaps between clouds and
 * treetops, drifting slowly. 1 in the light, 0 in the shade.
 */
const GAPS_GLSL = /* glsl */ `
uniform sampler2D uSnowMap;
uniform float uShafts;
float gaps(vec2 p) {
  vec2 at = p + vec2(uTime * 0.35, uTime * 0.12);
  float wide = texture2D(uSnowMap, at / 53.0).b, small = texture2D(uSnowMap, at.yx / 15.0 + 0.37).b;
  return smoothstep(0.5, 0.6, wide * 0.42 + small * 0.58);
}`;

/** Same terrain as groundY() in sim.ts, plus the banks outside the piste. */
export const GROUND_GLSL = /* glsl */ `
uniform vec2 uBanks; // bank rise at -x, at +x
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
  return (off < 0.0 ? uBanks.x : uBanks.y) * e * e / (e + 5.0);
}
float groundY(vec2 p) {
  return -${f(SLOPE)} * p.y + 1.1 * sin(p.y * 0.052) + 0.32 * sin(p.y * 0.13 + p.x * 0.11)
    + 0.24 * sin(p.x * 0.31 - p.y * 0.045) + bankY(p.x - centerX(p.y)) + lipY(p.x - centerX(p.y), p.y);
}`;

/**
 * At the start and on the end screen the hill curves away behind a place, which opens
 * the sky at the top. It is part of the land: the camera moves on and it stays there.
 */
const BEND_GLSL = /* glsl */ `
uniform vec3 uFocus;
uniform vec2 uHill;
uniform vec2 uAway;
uniform vec4 uBend; // start, strength, haze distance, crest
float awayFrom(vec3 w) { return dot(w.xz - uHill, uAway); }
/** at: whose place counts. Things that stand on the hill go down as a whole, or they would lose their shape. */
vec3 bend(vec3 w, vec3 at) {
  float d = max(awayFrom(at) - uBend.x, 0.0);
  float past = max(d - uBend.w, 0.0); // beyond the crest, drop out of sight quickly
  w.y -= uBend.y * d * d + 2.2 * uBend.y * past * past;
  return w;
}
vec3 bend(vec3 w) { return bend(w, w); }
uniform float uRidge;
float hazeAt(vec3 w) { return uRidge * smoothstep(uBend.x, uBend.x + uBend.z, awayFrom(w)); }`;

const WORLD_GLSL = /* glsl */ `
#ifdef GHOST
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
    // An unused corner of the matrix says how much a tree lets through, or the colour of a flag.
    #ifdef GHOST
      vGhost = instanceMatrix[0][3];
    #endif
    w = vec4((instanceMatrix * w).xyz, 1.0);
    origin = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
  #else
    origin = modelMatrix[3].xyz;
  #endif
  w = modelMatrix * w;
  #ifdef SWAY
    float h = max(w.y - origin.y, 0.0);
    #ifdef GHOST
      vGhost *= smoothstep(0.75, 1.15, h); // the foot stays solid: that is what one runs into
    #endif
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

/** A cloud over the top of the picture, land and sky alike, while the view behind it changes. */
const CLOUD_GLSL = /* glsl */ `
uniform float uScreenH;
uniform vec3 uMist;
uniform vec3 uCloud; // from which height it is seen and hides everything (0..1 of the screen), how much there is
vec3 cloud(vec3 c) { return mix(c, uMist, uCloud.z * smoothstep(uCloud.x, uCloud.y, gl_FragCoord.y / uScreenH)); }`;

const TINT_GLSL = /* glsl */ `
${CLOUD_GLSL}
uniform vec3 uHaze;
uniform vec3 uDepth;
uniform vec2 uMistBand; // where it starts (0..1 of the screen height), strength
vec3 atmosphere(vec3 c, float haze) {
  float up = gl_FragCoord.y / uScreenH, low = 1.0 - up;
  c = mix(c, uDepth, 0.3 * low * low);
  c = mix(c, uHaze, haze * 0.72);
  return cloud(mix(c, uMist, uMistBand.y * smoothstep(uMistBand.x, 1.0, up)));
}`;

/** Colours decided per instance: gates alternate, people dress as they like. */
const COLOR_GLSL = /* glsl */ `
vec4 paint(vec4 col, vec3 origin) {
  #ifdef FLAG
    float tint = instanceMatrix[0][3]; // an unused corner of the matrix
    vec3 c = tint > 1.5 ? vec3(1.0, 0.45, 0.06) : tint < 0.5 ? vec3(0.93, 0.17, 0.16) : vec3(0.09, 0.33, 0.86);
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
#ifdef MAP
  varying vec2 vMap;
#endif
#ifdef DRAPE
  ${GROUND_GLSL}
#endif
#ifdef ICE
  varying vec2 vIce; // from its middle, 1 at the edge
  varying vec2 vAt;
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
  #ifdef ICE
    vIce = position.xz / vec2(2.5, 3.9);
    vAt = w.xz;
  #endif
  vec4 col = paint(aCol, origin);
  vCol = col.rgb;
  #ifdef SWAY
    vCol *= 0.86 + 0.28 * tone;
  #endif
  vGlow = col.a;
  vHaze = hazeAt(w.xyz);
  vGlowPos = w.xz - uFocus.xz;
  #ifdef LONG
    origin = w.xyz; // it follows the snow, or goes on into the next piece
  #endif
  gl_Position = projectionMatrix * viewMatrix * vec4(bend(w.xyz, origin), 1.0);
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
#ifdef GHOST
  varying float vGhost;
#endif
#ifdef FADE
  uniform float uFade; // 0: solid, 1: gone
#endif
#ifdef ICE
  uniform sampler2D uIceMap;
  uniform sampler2D uSnowMap;
  uniform vec3 uEye; // towards the camera
  uniform vec3 uSkyTop;
  uniform vec3 uSkyLow;
  uniform vec3 uSunCol;
  uniform vec3 uSnowLit;
  uniform vec3 uSnowShade;
  varying vec2 vIce;
  varying vec2 vAt;
  /** The roughness map decides everything here: what mirrors the sky, what shines and what is just frost. */
  vec4 ice() {
    vec4 m = texture2D(uIceMap, vAt / 5.5);
    float rim = length(vIce) + (texture2D(uSnowMap, vAt / 4.0).b - 0.5) * 0.42;
    float rough = clamp(m.b + 0.9 * smoothstep(0.62, 0.95, rim), 0.08, 1.0);
    vec3 n = normalize(vec3((0.5 - m.r) * 0.75, 1.0, ${f(SLOPE)} + (0.5 - m.g) * 0.75));
    // The camera has no perspective, so without this a reflection would never move over the ice.
    vec3 eye = normalize(uEye + vec3(vGlowPos.x, 0.0, vGlowPos.y) * 0.03);
    vec3 r = reflect(-eye, n), h = normalize(uSunDir + eye);
    // A mirrored sky, with soft clouds that blur where the surface is rough.
    float cloud = texture2D(uSnowMap, r.xz * 0.42 + vAt * 0.012, rough * 6.0).b;
    vec3 sky = mix(uSkyTop, mix(uSkyLow, vec3(1.0), 0.35), smoothstep(0.36, 0.66, cloud));
    float mirror = (0.24 + 0.76 * pow(1.0 - max(dot(n, eye), 0.0), 3.0)) * (1.0 - rough);
    // Sun: a tight glint on polished ice, a wide sheen on the rest (GGX).
    float a = rough * rough + 0.012, nh = max(dot(n, h), 0.0), k = nh * nh * (a * a - 1.0) + 1.0;
    float shine = min(a * a / (3.14159 * k * k), 9.0) * 0.16;
    // Seen through the ice: darker where it is deep, with the cracks going down into it.
    vec2 slip = uEye.xz / uEye.y * 0.16;
    float below = texture2D(uIceMap, (vAt - slip) / 5.5).a, deeper = texture2D(uIceMap, (vAt - slip * 2.2) / 5.5).a;
    float bed = texture2D(uSnowMap, (vAt - slip * 3.0) / 7.0).b;
    vec3 body = mix(vec3(0.1, 0.42, 0.62), vec3(0.4, 0.78, 0.9), smoothstep(0.3, 0.7, bed)) * mix(uSnowShade, uSnowLit, 0.55) * 1.12;
    body += (below * 0.2 + deeper * 0.1) * uSnowLit;
    vec3 c = mix(body, sky, mirror) + uSunCol * shine;
    float frost = smoothstep(0.34, 0.95, rough);
    c = mix(c, mix(uSnowShade, uSnowLit, 0.62 + 0.5 * (n.x * uSunDir.x + n.z * uSunDir.z)), frost * 0.72);
    c = mix(c, uSnowLit, m.a * 0.55);
    return vec4(c, 1.0 - smoothstep(0.92, 1.03, rim));
  }
#endif
void main() {
  #ifdef FADE
    if (uFade > 0.02) {
      vec2 at = mod(floor(gl_FragCoord.xy / uDot), 4.0), low = mod(at, 2.0), high = floor(at / 2.0);
      float turn = 4.0 * (2.0 * abs(low.x - low.y) + low.y) + 2.0 * abs(high.x - high.y) + high.y;
      if ((turn + 0.5) / 16.0 < uFade) discard;
    }
  #endif
  #ifdef GHOST
    // A fine mesh instead of transparency: no sorting, and the shape stays readable.
    if (vGhost > 0.02) {
      vec2 cell = mod(floor(gl_FragCoord.xy / uDot), 4.0);
      vec2 half2 = mod(cell, 2.0);
      float order = (4.0 * abs(half2.x - half2.y) + 2.0 * half2.y + abs(floor(cell.x / 2.0) - floor(cell.y / 2.0)) + 0.5) / 8.0;
      if (order < vGhost * 0.5) discard;
    }
  #endif
  #ifdef FAINT
    float alpha = 0.42;
  #else
    float alpha = 1.0;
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
  #ifdef ICE
    vec4 solid = ice();
    c = solid.rgb + solid.rgb * vec3(1.0, 0.86, 0.6) * uLamp.z * 1.3 * exp(-dot(q, q) * 0.03);
    alpha = solid.a;
  #endif
  gl_FragColor = vec4(atmosphere(c, vHaze * (1.0 - 0.6 * vGlow)), alpha);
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
  vHaze = hazeAt(w);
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
  vHaze = hazeAt(w);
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
uniform vec3 uEye;
${GAPS_GLSL}
${TINT_GLSL}
float hash2(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
uniform sampler2D uDots;
/** Soft noise. The chip blends the four dots around by itself, so it takes one look at the map and no sums. */
float noise(vec2 p) {
  vec2 u = fract(p);
  return texture2D(uDots, (floor(p) + u * u * (3.0 - 2.0 * u) + 0.5) / 256.0).r;
}
void main() {
  vec3 n = normalize(cross(dFdx(vRel), dFdy(vRel)));
  if (n.y < 0.0) n = -n;
  // Drifts and ripples left by the wind: deep in the wild snow, barely there where it is groomed.
  float side = abs(vOff), wild = smoothstep(${f(HALF_WIDTH - 1.1)}, ${f(HALF_WIDTH + 1.4)}, side);
  vec4 drift = texture2D(uSnowMap, vTex / 19.0), fine = texture2D(uSnowMap, vTex.yx * vec2(1.0, -1.0) / 6.3 + 0.21);
  vec2 lean = (drift.rg - 0.5) * mix(0.11, 0.46, wild) + (fine.gr - 0.5) * vec2(-1.0, 1.0) * mix(0.06, 0.22, wild);
  n = normalize(n - vec3(lean.x, 0.0, lean.y));
  float flat0 = dot(normalize(vec3(0.0, 1.0, ${f(SLOPE)})), uSunDir);
  float l = clamp(0.86 + (dot(n, uSunDir) - flat0) * 2.8, 0.0, 1.0);
  // Wind-packed streaks running downhill: they are what makes the speed readable.
  float streak = noise(vec2(vTex.x * 1.5 + vTex.y * 0.05, vTex.y * 0.14)) * 0.6
    + noise(vec2(vTex.x * 4.2, vTex.y * 0.4)) * 0.4;
  l -= smoothstep(0.52, 0.8, streak) * 0.2;
  l -= smoothstep(${f(HALF_WIDTH - 0.9)}, ${f(HALF_WIDTH + 0.6)}, abs(vOff)) * 0.12;
  // Hollows stay a little darker, and fresh snow is never perfectly smooth.
  l += (drift.b - 0.5) * mix(0.08, 0.3, wild) + (fine.a - 0.5) * 0.05;
  // The comb of the snowcat: grooves that follow the piste, worn away in places.
  float groove = vOff / 0.42, thin = fwidth(groove);
  l += 0.055 * sin(groove * 6.2832) * (1.0 - smoothstep(0.25, 0.5, thin)) * (1.0 - wild) * smoothstep(0.62, 0.42, fine.b);
  // Light and shade that come down with the shafts in the air.
  l -= (1.0 - gaps(vTex)) * uShafts * mix(0.1, 0.24, wild);
  vec3 c = mix(uSnowShade, uSnowLit, clamp(l, 0.0, 1.0));
  // Dye on the snow, as on race courses: both edges, every 100 m, and the player's own best.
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
  // Each one is a crystal with its own facing: it flashes as the skier goes by.
  vec2 g = floor(vTex * 11.0), spot = fract(vTex * 11.0) - 0.5;
  float sp = hash2(g);
  if (sp > 0.985) {
    float face = fract(sp * 7919.0), turn = dot(vRel.xz, vec2(0.23, 0.31)) + uTime * 0.25 + face * 6.2832;
    float flash = pow(0.5 + 0.5 * sin(turn * 2.0), 14.0) * smoothstep(0.42, 0.1, length(spot));
    c += uSunCol * flash * (0.35 + 0.45 * smoothstep(0.3, 0.8, l)) * (1.0 - 0.4 * uNight);
  }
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
uniform vec3 uView; // width, height, horizon ndc y
uniform vec3 uSkyTop;
uniform vec3 uSkyLow;
uniform vec3 uSunCol;
uniform vec3 uDisc; // x, y, radius above the horizon
uniform float uNight;
uniform float uTime;
uniform float uScroll;
varying vec2 vNdc;
${CLOUD_GLSL}
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise1(float x) { float i = floor(x), u = fract(x); u = u * u * (3.0 - 2.0 * u); return mix(hash(vec2(i, 3.0)), hash(vec2(i + 1.0, 3.0)), u); }
void main() {
  vec2 p = vec2(vNdc.x * uView.x, (vNdc.y - uView.z) * uView.y) * 0.5;
  float up = clamp(p.y / 8.0, 0.0, 1.0);
  vec3 c = mix(uSkyLow, uSkyTop, pow(up, 0.75));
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
  gl_FragColor = vec4(cloud(c), 1.0);
}`;

/**
 * Flat peaks drawn in screen space, in metres relative to the horizon. Lower ranges stand
 * closer and in front, down to the bottom of the valley, so that there is always land behind the hill.
 */
export const RANGES_WIDE = 144;
export const mountainVertex = /* glsl */ `
attribute vec4 aPeak; // peak centre x, layer 0..5, face tone, where its mist begins
uniform vec3 uView;
uniform float uScroll;
varying float vTone;
varying float vLayer;
varying float vY;
void main() {
  float span = ${f(RANGES_WIDE)};
  float cx = mod(aPeak.x - uScroll * (0.25 + aPeak.y * 0.3), span) - span * 0.5;
  vec2 p = vec2(cx + position.x, position.y);
  vTone = aPeak.z;
  vLayer = aPeak.y;
  vY = p.y - aPeak.w;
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
${CLOUD_GLSL}
void main() {
  vec3 base = mix(uMtnFar, uMtnNear, min(vLayer * 0.5, 1.0));
  // The closer ones are deeper in colour.
  base *= 1.0 - 0.07 * max(vLayer - 2.0, 0.0);
  vec3 c = vTone > 1.5 ? mix(base, uSnowLit, 0.62) : vTone > 0.5 ? mix(base, uSnowLit, 0.16) : base * 0.93;
  c = mix(uSkyLow, c, smoothstep(0.0, 5.0 - min(vLayer, 2.0) * 0.6, vY) * (1.0 - 0.09 * max(vLayer - 2.0, 0.0)));
  gl_FragColor = vec4(cloud(c), 1.0);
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

// --- Light in the air --------------------------------------------------------
//
// Worked out on a small picture and laid over the scene. For every point it goes up from
// the snow towards the camera through a few metres of air with some snow dust in it, and
// adds up how much of it the sun reaches. Lamps are simpler: how much of the glow or beam
// a line of sight crosses only depends on how close it passes.

export const airVertex = /* glsl */ `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export const airFragment = /* glsl */ `
uniform float uTime;
uniform vec3 uFocus;
uniform vec3 uEye;
uniform vec3 uSunDir;
uniform vec4 uPane; // left, bottom, width and height of the picture, in metres from the focus
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec2 uAway;
uniform vec4 uBend;
uniform float uRidge;
uniform vec2 uHill;
uniform vec3 uSunCol;
uniform vec3 uShadow;
uniform float uNight;
uniform vec4 uGlow[${GLOWS}]; // where on the picture, reach, strength
uniform vec4 uBeam[${BEAMS}]; // where it starts on the picture, and where a metre of it goes
uniform vec2 uBeamPower[${BEAMS}]; // strength, reach
varying vec2 vUv;
${GAPS_GLSL}
const float TOP = 9.0;
const int STEPS = 12;
void main() {
  vec2 at = uPane.xy + vUv * uPane.zw;
  vec3 p = uRight * at.x + uUp * at.y;
  // Down to the snow, taken as a plane.
  float rise = uEye.y + ${f(SLOPE)} * uEye.z;
  vec3 foot = p - uEye * ((p.y + ${f(SLOPE)} * p.z + 0.6) / rise);
  vec2 slant = uSunDir.xz / (uSunDir.y + ${f(SLOPE)} * uSunDir.z);
  float lit = 0.0, dim = 0.0, dust = 0.0;
  for (int i = 0; i < STEPS; i++) {
    float h = (float(i) + 0.5) * TOP / float(STEPS);
    vec2 q = foot.xz + uFocus.xz + uEye.xz * (h / rise);
    float thick = exp(-h * 0.13);
    float sun = gaps(q - slant * h);
    lit += sun * thick;
    dim += (1.0 - sun) * thick;
  }
  vec2 low = foot.xz + uFocus.xz + uEye.xz * (1.5 / rise);
  dust = texture2D(uSnowMap, low / 13.0 + vec2(uTime * 0.06, -uTime * 0.02)).b * 0.6 + texture2D(uSnowMap, low.yx / 5.0 - uTime * 0.05).b * 0.4;
  lit *= (0.55 + 0.9 * dust) / float(STEPS);
  dim /= float(STEPS);
  float away = dot(foot.xz + uFocus.xz - uHill, uAway);
  float here = 1.0 - uRidge * smoothstep(uBend.x, uBend.x + uBend.z * 0.7, away);
  float bright = uShafts * here * lit * 0.72, dark = uShafts * here * dim * 0.15 * (1.0 - 0.5 * uNight);
  vec3 sunny = mix(uSunCol, vec3(0.5, 1.0, 0.82), uNight * 0.7);
  // Colour already multiplied by how much it covers.
  vec4 sum = vec4(sunny * bright + uShadow * dark, bright * mix(0.8, 0.3, uNight) + dark);

  float lamps = 0.0;
  for (int i = 0; i < ${GLOWS}; i++) {
    float d = length(at - uGlow[i].xy) / max(uGlow[i].z, 0.01);
    lamps += uGlow[i].w * (0.5 * exp(-d * d * 7.0) + 0.42 * exp(-d * 3.2)) * smoothstep(1.6, 0.8, d);
  }
  for (int i = 0; i < ${BEAMS}; i++) {
    vec2 way = uBeam[i].zw, to = at - uBeam[i].xy;
    float metre = max(length(way), 0.05), along = dot(to, way) / (metre * metre), aside = dot(to, vec2(-way.y, way.x)) / metre;
    float wide = 0.16 + max(along, 0.0) * 0.27;
    lamps += uBeamPower[i].x * smoothstep(-0.15, 0.5, along) * exp(-max(along, 0.0) / uBeamPower[i].y) * exp(-aside * aside / (wide * wide)) * (0.35 + 0.65 / (1.0 + wide));
  }
  lamps *= 0.6 + 0.8 * dust;
  sum += vec4(vec3(1.0, 0.84, 0.56) * lamps, lamps * 0.35);
  gl_FragColor = sum;
}`;

/** Lays that picture over the scene. */
export const veilFragment = /* glsl */ `
uniform sampler2D uAir;
varying vec2 vUv;
void main() {
  // A grain finer than a shade of colour, against bands.
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  gl_FragColor = max(texture2D(uAir, vUv) + vec4(vec3(grain / 255.0), 0.0), 0.0);
}`;
