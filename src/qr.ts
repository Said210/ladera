// QR codes for short links, made here: bytes, correction level M, versions 1 to 6
// (up to 106 characters), which is plenty for the address of a party.

/** Per version: correction codewords in each block, and data codewords of every block. */
const BLOCKS: [correction: number, data: number[]][] = [
  [10, [16]], [16, [28]], [26, [44]], [18, [32, 32]], [24, [43, 43]], [16, [27, 27, 27, 27]],
];

// Arithmetic in GF(256), as the standard defines it.
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, v = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = v;
  LOG[v] = i;
  v = v & 128 ? (v << 1) ^ 0x11d : v << 1;
}
const times = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function correction(data: number[], count: number) {
  let poly = [1];
  for (let i = 0; i < count; i++) {
    const next = [...poly, 0];
    poly.forEach((c, k) => { next[k + 1] ^= times(c, EXP[i]); });
    poly = next;
  }
  const rest = [...data, ...new Array<number>(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const lead = rest[i];
    if (lead) poly.forEach((c, k) => { rest[i + k] ^= times(c, lead); });
  }
  return rest.slice(data.length);
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Rows of dark (true) and light modules, without the quiet margin. Null when the text is too long. */
export function qr(text: string): boolean[][] | null {
  const bytes = [...new TextEncoder().encode(text)];
  const version = BLOCKS.findIndex(([, data]) => data.reduce((sum, n) => sum + n, 0) >= bytes.length + 2) + 1;
  if (!version) return null;
  const [checks, sizes] = BLOCKS[version - 1], room = sizes.reduce((sum, n) => sum + n, 0);

  // Four bits for the mode, eight for the length, the text, and padding.
  const nibbles = [4, bytes.length >> 4, bytes.length & 15, ...bytes.flatMap((b) => [b >> 4, b & 15]), 0];
  const words: number[] = [];
  for (let i = 0; i < nibbles.length; i += 2) words.push((nibbles[i] << 4) | nibbles[i + 1]);
  for (let i = 0; words.length < room; i++) words.push(i % 2 ? 0x11 : 0xec);

  let from = 0;
  const blocks = sizes.map((n) => words.slice(from, (from += n)));
  const extras = blocks.map((block) => correction(block, checks));
  const stream: number[] = [];
  for (let i = 0; i < sizes[0]; i++) for (const block of blocks) stream.push(block[i]);
  for (let i = 0; i < checks; i++) for (const extra of extras) stream.push(extra[i]);

  const n = version * 4 + 17;
  const dark = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const set = (x: number, y: number, on: boolean) => {
    if (x < 0 || y < 0 || x >= n || y >= n) return;
    dark[y][x] = on;
    fixed[y][x] = true;
  };
  for (let i = 0; i < n; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
  const square = (cx: number, cy: number, radius: number, isDark: (ring: number) => boolean) => {
    for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) set(cx + x, cy + y, isDark(Math.max(Math.abs(x), Math.abs(y))));
  };
  for (const [x, y] of [[3, 3], [n - 4, 3], [3, n - 4]]) square(x, y, 4, (ring) => ring !== 2 && ring !== 4);
  if (version > 1) square(n - 7, n - 7, 2, (ring) => ring !== 1);

  const format = (mask: number) => {
    let rest = mask; // level M is 00
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >> 9) * 0x537);
    const bits = ((mask << 10) | rest) ^ 0x5412, bit = (i: number) => ((bits >> i) & 1) === 1;
    for (let i = 0; i < 6; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
    set(8, n - 8, true);
  };
  format(0); // keeps their place

  let at = 0;
  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const y = ((right + 1) & 2) === 0 ? n - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (fixed[y][x]) continue;
        dark[y][x] = at < stream.length * 8 && ((stream[at >> 3] >> (7 - (at & 7))) & 1) === 1;
        at++;
      }
    }
  }

  const flip = (mask: number) => {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y][x] && MASKS[mask](x, y)) dark[y][x] = !dark[y][x];
  };
  let best = 0, least = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask);
    format(mask);
    const cost = penalty(dark);
    if (cost < least) { least = cost; best = mask; }
    flip(mask);
  }
  flip(best);
  format(best);
  return dark;
}

/** How hard a pattern would be to read: the standard asks for the mask with the least. */
function penalty(dark: boolean[][]) {
  const n = dark.length;
  let cost = 0, count = 0;
  for (const get of [(a: number, b: number) => dark[a][b], (a: number, b: number) => dark[b][a]]) {
    for (let a = 0; a < n; a++) {
      let run = 0, line = '0000';
      for (let b = 0; b < n; b++) {
        run = b && get(a, b) === get(a, b - 1) ? run + 1 : 1;
        if (run === 5) cost += 3;
        else if (run > 5) cost++;
        line += get(a, b) ? '1' : '0';
      }
      line += '0000';
      for (const like of ['10111010000', '00001011101']) for (let i = line.indexOf(like); i >= 0; i = line.indexOf(like, i + 1)) cost += 40;
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (dark[y][x]) count++;
      if (x && y && dark[y][x] === dark[y][x - 1] && dark[y][x] === dark[y - 1][x] && dark[y][x] === dark[y - 1][x - 1]) cost += 3;
    }
  }
  return cost + 10 * Math.floor(Math.abs((count * 20) / (n * n) - 10));
}
