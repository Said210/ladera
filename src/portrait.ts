// Pictures of the clothes for the shop, taken of the very models the skier wears.
import { Mesh, OrthographicCamera, Scene, ShaderMaterial, Vector3, WebGLRenderTarget, type WebGLRenderer } from 'three';
import { WARES, type Look } from './models';

const SIZE = 168; // dots: three for each point of the page

const vertexShader = /* glsl */ `
attribute vec4 aCol;
varying vec3 vCol;
varying vec3 vN;
void main() {
  vCol = aCol.rgb;
  vN = normalMatrix * normal;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
/** Sun from above on one side and the light of the snow from below, so that no face goes dark. */
const fragmentShader = /* glsl */ `
varying vec3 vCol;
varying vec3 vN;
void main() {
  vec3 n = normalize(vN);
  float sun = smoothstep(-0.35, 0.95, dot(n, normalize(vec3(-0.5, 0.75, 0.6))));
  vec3 c = vCol * mix(vec3(0.66, 0.68, 0.82), vec3(1.1, 1.07, 1.02), sun);
  c += (1.0 - vCol) * 0.1 * smoothstep(0.75, 1.0, sun);
  gl_FragColor = vec4(min(c, 1.0), 1.0);
}`;

const material = new ShaderMaterial({ vertexShader, fragmentShader });

/** Uses the renderer of the game: a second one would cost a phone memory it needs. */
export function portrait(renderer: WebGLRenderer, kind: keyof typeof WARES, look: Look) {
  const geo = WARES[kind](look);
  const scene = new Scene(), mesh = new Mesh(geo, material), target = new WebGLRenderTarget(SIZE, SIZE, { samples: 4 });
  mesh.rotation.set(kind === 'scarf' ? 0.25 : 0.12, kind === 'coat' ? -0.3 : -0.42, 0, 'XYZ');
  mesh.updateMatrixWorld();
  scene.add(mesh);
  // As big as fits, whatever its shape.
  const p = geo.getAttribute('position'), at = new Vector3(), min = new Vector3(1e3, 1e3, 0), max = min.clone().negate();
  for (let i = 0; i < p.count; i++) {
    at.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld);
    min.min(at);
    max.max(at);
  }
  const half = Math.max(max.x - min.x, max.y - min.y) * 0.515, x = (min.x + max.x) / 2, y = (min.y + max.y) / 2;
  const camera = new OrthographicCamera(x - half, x + half, y + half, y - half, -5, 5);

  const alpha = renderer.getClearAlpha(), dots = new Uint8Array(SIZE * SIZE * 4);
  renderer.setClearAlpha(0);
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, dots);
  renderer.setRenderTarget(null);
  renderer.setClearAlpha(alpha);
  geo.dispose();
  target.dispose();

  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!;
  canvas.width = canvas.height = SIZE;
  const picture = ctx.createImageData(SIZE, SIZE);
  // The graphics chip counts rows from the bottom, and its edges come mixed with black.
  for (let row = 0; row < SIZE; row++) picture.data.set(dots.subarray((SIZE - 1 - row) * SIZE * 4, (SIZE - row) * SIZE * 4), row * SIZE * 4);
  for (let i = 0; i < picture.data.length; i += 4) {
    const a = picture.data[i + 3] / 255;
    if (a > 0 && a < 1) for (let k = 0; k < 3; k++) picture.data[i + k] /= a;
  }
  ctx.putImageData(picture, 0, 0);
  return canvas;
}
