// cat-innocent-20261213 — "One Image: The Cat Is Innocent"
//
// One flat-shape picture, drawn entirely by this program (no downloads, no
// external images, no libraries): a cat with a golden halo, eyes serenely
// closed, one paw pressed to its heart in a solemn oath of innocence —
// while the other paw, behind its back, holds the very large skeleton of
// the pet goldfish. The empty fishbowl sits beside it. No caption: the
// halo, the oath and the skeleton carry the whole joke at thumbnail size.
//
// Rendering: a tiny supersampling rasterizer (2x, box-downscaled for clean
// edges) plus a hand-written PNG encoder (CRC32 + zlib). Fully
// deterministic: two runs produce byte-identical output.

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SIZE = 1024; // final image is SIZE x SIZE, within the 1024 gate
const SS = 2; // supersample factor
const W = SIZE * SS;

type RGB = [number, number, number];

const px = new Uint8ClampedArray(W * W * 3);

function setPx(x: number, y: number, c: RGB): void {
  if (x < 0 || y < 0 || x >= W || y >= W) return;
  const i = (y * W + x) * 3;
  px[i] = c[0];
  px[i + 1] = c[1];
  px[i + 2] = c[2];
}

// Paint every supersampled pixel whose logical (1024-space) centre passes
// `inside`, scanning only the given logical bounding box.
function paint(
  box: [number, number, number, number],
  c: RGB,
  inside: (x: number, y: number) => boolean,
): void {
  const x0 = Math.max(0, Math.floor(box[0] * SS));
  const y0 = Math.max(0, Math.floor(box[1] * SS));
  const x1 = Math.min(W - 1, Math.ceil(box[2] * SS));
  const y1 = Math.min(W - 1, Math.ceil(box[3] * SS));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (inside((x + 0.5) / SS, (y + 0.5) / SS)) setPx(x, y, c);
    }
  }
}

function rect(x: number, y: number, w: number, h: number, c: RGB): void {
  paint([x, y, x + w, y + h], c, (a, b) => a >= x && a < x + w && b >= y && b < y + h);
}

function ellipse(
  cx: number, cy: number, rx: number, ry: number, c: RGB, rot = 0,
): void {
  const r = Math.max(rx, ry);
  const cos = Math.cos(-rot);
  const sin = Math.sin(-rot);
  paint([cx - r, cy - r, cx + r, cy + r], c, (a, b) => {
    const dx = a - cx;
    const dy = b - cy;
    const u = (dx * cos - dy * sin) / rx;
    const v = (dx * sin + dy * cos) / ry;
    return u * u + v * v <= 1;
  });
}

function circle(cx: number, cy: number, r: number, c: RGB): void {
  ellipse(cx, cy, r, r, c);
}

// Elliptical ring (halo, bowl rim): inside the outer ellipse, outside inner.
function ring(
  cx: number, cy: number, rx: number, ry: number, thick: number, c: RGB, rot = 0,
): void {
  const r = Math.max(rx, ry) + thick;
  const cos = Math.cos(-rot);
  const sin = Math.sin(-rot);
  paint([cx - r, cy - r, cx + r, cy + r], c, (a, b) => {
    const dx = a - cx;
    const dy = b - cy;
    const u = dx * cos - dy * sin;
    const v = dx * sin + dy * cos;
    const outer = (u / (rx + thick / 2)) ** 2 + (v / (ry + thick / 2)) ** 2 <= 1;
    const inner = (u / Math.max(1, rx - thick / 2)) ** 2 + (v / Math.max(1, ry - thick / 2)) ** 2 <= 1;
    return outer && !inner;
  });
}

function poly(points: [number, number][], c: RGB): void {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  paint(
    [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    c,
    (a, b) => {
      let inside = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [xi, yi] = points[i];
        const [xj, yj] = points[j];
        if (yi > b !== yj > b && a < ((xj - xi) * (b - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
      return inside;
    },
  );
}

// Thick round-ended line segment — limbs, whiskers, ribs, stripes.
function capsule(
  x1: number, y1: number, x2: number, y2: number, r: number, c: RGB,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy || 1;
  paint(
    [Math.min(x1, x2) - r, Math.min(y1, y2) - r, Math.max(x1, x2) + r, Math.max(y1, y2) + r],
    c,
    (a, b) => {
      const t = Math.max(0, Math.min(1, ((a - x1) * dx + (b - y1) * dy) / len2));
      const ex = a - (x1 + t * dx);
      const ey = b - (y1 + t * dy);
      return ex * ex + ey * ey <= r * r;
    },
  );
}

// Curved stroke along a circular arc (closed eyes, mouth, tail).
function arc(
  cx: number, cy: number, r: number, a0: number, a1: number, thick: number, c: RGB,
): void {
  const steps = Math.max(8, Math.floor(Math.abs(a1 - a0) * r / 6));
  let prev: [number, number] = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)];
  for (let i = 1; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    const next: [number, number] = [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    capsule(prev[0], prev[1], next[0], next[1], thick / 2, c);
    prev = next;
  }
}

// --- PNG encoder (no dependencies) ----------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let v = n;
    for (let k = 0; k < 8; k++) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1;
    table[n] = v >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let v = 0xffffffff;
  for (const byte of buf) v = CRC_TABLE[(v ^ byte) & 0xff] ^ (v >>> 8);
  return (v ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(): Buffer {
  // Box-downscale the supersampled buffer to SIZE x SIZE.
  const raw = Buffer.alloc(SIZE * (1 + SIZE * 3));
  for (let y = 0; y < SIZE; y++) {
    const rowStart = y * (1 + SIZE * 3);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < SIZE; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let dy = 0; dy < SS; dy++) {
          for (let dx = 0; dx < SS; dx++) {
            sum += px[((y * SS + dy) * W + (x * SS + dx)) * 3 + ch];
          }
        }
        raw[rowStart + 1 + x * 3 + ch] = Math.round(sum / (SS * SS));
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- The picture ------------------------------------------------------------

const WALL: RGB = [18, 64, 60];
const FLOOR: RGB = [11, 42, 40];
const GLOW: RGB = [255, 241, 205];
const ORANGE: RGB = [245, 154, 60];
const ORANGE_DARK: RGB = [214, 108, 30];
const CREAM: RGB = [255, 233, 198];
const PINK: RGB = [244, 140, 150];
const BLUSH: RGB = [250, 176, 152];
const BROWN: RGB = [74, 44, 28];
const GOLD: RGB = [250, 197, 66];
const GOLD_DARK: RGB = [216, 154, 32];
const BONE: RGB = [252, 250, 240];
const OUTLINE: RGB = [14, 48, 45];
const GLASS: RGB = [132, 192, 205];
const WATER: RGB = [86, 172, 202];

function sparkle(cx: number, cy: number, r: number, c: RGB): void {
  poly(
    [
      [cx, cy - r], [cx + r * 0.22, cy - r * 0.22], [cx + r, cy],
      [cx + r * 0.22, cy + r * 0.22], [cx, cy + r], [cx - r * 0.22, cy + r * 0.22],
      [cx - r, cy], [cx - r * 0.22, cy - r * 0.22],
    ],
    c,
  );
}

// A bone with a dark cartoon outline, readable on cream and teal alike.
function bone(x1: number, y1: number, x2: number, y2: number, r: number): void {
  capsule(x1, y1, x2, y2, r + 5, OUTLINE);
  capsule(x1, y1, x2, y2, r, BONE);
}

function drawFishSkeleton(): void {
  // Spine runs from the cat's hidden paw (lower left) up to the skull.
  const tail: [number, number] = [698, 648];
  const neck: [number, number] = [862, 502];
  const dx = neck[0] - tail[0];
  const dy = neck[1] - tail[1];
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const pxn = -uy; // perpendicular
  const pyn = ux;

  // Forked tail fin at the gripped end.
  for (const s of [1, -1]) {
    const tip: [number, number] = [
      tail[0] - ux * 112 + pxn * 76 * s,
      tail[1] - uy * 112 + pyn * 76 * s,
    ];
    const mid: [number, number] = [tail[0] - ux * 18, tail[1] - uy * 18];
    poly([tail, [tip[0], tip[1]], mid], OUTLINE);
    poly(
      [
        [tail[0] - ux * 6, tail[1] - uy * 6],
        [tail[0] - ux * 98 + pxn * 60 * s, tail[1] - uy * 98 + pyn * 60 * s],
        [tail[0] - ux * 20, tail[1] - uy * 20],
      ],
      BONE,
    );
  }

  // Ribs, longest in the middle, swept slightly toward the tail.
  const ribs: [number, number][] = [
    [0.16, 58], [0.32, 80], [0.48, 92], [0.64, 88], [0.8, 70], [0.93, 48],
  ];
  for (const [t, ribLen] of ribs) {
    const cx = tail[0] + dx * t;
    const cy = tail[1] + dy * t;
    for (const s of [1, -1]) {
      bone(
        cx, cy,
        cx + pxn * ribLen * s - ux * 22,
        cy + pyn * ribLen * s - uy * 22,
        8,
      );
    }
  }

  // Spine over the rib roots.
  bone(tail[0], tail[1], neck[0], neck[1], 11);

  // Skull: outlined bone ellipse along the spine, dark eye socket, jaw.
  const ang = Math.atan2(dy, dx);
  const hx = neck[0] + ux * 46;
  const hy = neck[1] + uy * 46;
  ellipse(hx, hy, 62, 52, OUTLINE, ang);
  ellipse(hx, hy, 54, 44, BONE, ang);
  circle(hx + ux * 8 - pxn * 6, hy + uy * 8 - pyn * 6, 15, OUTLINE);
  bone(
    hx + ux * 34 + pxn * 26, hy + uy * 34 + pyn * 26,
    hx - ux * 6 + pxn * 40, hy - uy * 6 + pyn * 40,
    8,
  );
  // Pointed snout and a gill curve, so the skull reads as a fish head.
  poly(
    [
      [hx + ux * 38 - pxn * 30, hy + uy * 38 - pyn * 30],
      [hx + ux * 96, hy + uy * 96],
      [hx + ux * 38 + pxn * 30, hy + uy * 38 + pyn * 30],
    ],
    BONE,
  );
  capsule(
    hx - ux * 22 - pxn * 34, hy - uy * 22 - pyn * 34,
    hx - ux * 34 + pxn * 30, hy - uy * 34 + pyn * 30,
    6, OUTLINE,
  );
}

function drawEmptyBowl(): void {
  // The goldfish's home, conspicuously unoccupied.
  ellipse(138, 922, 96, 20, OUTLINE);
  circle(138, 812, 98, GLASS);
  ellipse(138, 858, 84, 52, WATER);
  ellipse(138, 726, 66, 20, OUTLINE);
  ellipse(138, 724, 58, 15, [196, 232, 240]);
  capsule(84, 762, 70, 832, 9, [226, 246, 250]); // glass highlight
  circle(112, 800, 10, [196, 232, 240]); // one lonely bubble
  circle(150, 772, 7, [196, 232, 240]);
}

function drawCat(): void {
  // Tail curling around the front, tip neatly tucked — very composed.
  const tailPts: [number, number][] = [
    [308, 736], [214, 806], [216, 896], [292, 942],
  ];
  for (let i = 0; i + 1 < tailPts.length; i++) {
    capsule(tailPts[i][0], tailPts[i][1], tailPts[i + 1][0], tailPts[i + 1][1], 34, ORANGE);
  }
  circle(292, 942, 30, CREAM); // pale tail tip

  // The incriminating arm reaches behind the back to the skeleton.
  drawFishSkeleton();
  capsule(598, 686, 692, 646, 35, ORANGE);
  capsule(636, 656, 650, 690, 11, ORANGE_DARK);

  // Body and belly.
  ellipse(440, 728, 208, 222, ORANGE);
  ellipse(440, 762, 122, 162, CREAM);

  // Hind feet planted neatly side by side.
  for (const fx of [322, 562]) {
    ellipse(fx, 918, 80, 42, ORANGE);
    capsule(fx - 24, 892, fx - 24, 922, 5, BROWN);
    capsule(fx + 24, 892, fx + 24, 922, 5, BROWN);
  }

  // Ears with pink inners.
  poly([[298, 316], [322, 142], [446, 240]], ORANGE);
  poly([[582, 316], [558, 142], [434, 240]], ORANGE);
  poly([[330, 282], [344, 188], [412, 244]], PINK);
  poly([[550, 282], [536, 188], [468, 244]], PINK);

  // Head.
  circle(440, 388, 188, ORANGE);
  for (const sx of [392, 440, 488]) {
    capsule(sx, 222, sx, 272, 12, ORANGE_DARK); // forehead stripes
  }
  ellipse(440, 482, 110, 74, CREAM); // muzzle
  ellipse(318, 452, 34, 22, BLUSH);
  ellipse(562, 452, 34, 22, BLUSH);

  // Raised brows and serenely closed eyes: a face with nothing to hide.
  arc(362, 392, 46, Math.PI * 1.18, Math.PI * 1.82, 11, ORANGE_DARK);
  arc(518, 392, 46, Math.PI * 1.18, Math.PI * 1.82, 11, ORANGE_DARK);
  arc(362, 386, 44, Math.PI * 0.16, Math.PI * 0.84, 15, BROWN);
  arc(518, 386, 44, Math.PI * 0.16, Math.PI * 0.84, 15, BROWN);

  // Nose and the smallest possible smile.
  ellipse(440, 460, 23, 16, PINK);
  poly([[422, 466], [458, 466], [440, 486]], PINK);
  arc(421, 484, 19, Math.PI * 0.1, Math.PI * 0.9, 8, BROWN);
  arc(459, 484, 19, Math.PI * 0.1, Math.PI * 0.9, 8, BROWN);

  // Whiskers, all present and correct.
  for (const s of [1, -1]) {
    capsule(440 + s * 62, 468, 440 + s * 182, 446, 4, BROWN);
    capsule(440 + s * 66, 490, 440 + s * 188, 492, 4, BROWN);
    capsule(440 + s * 60, 512, 440 + s * 176, 536, 4, BROWN);
  }

  // One paw pressed to the heart: "I swear, it wasn't me."
  capsule(338, 706, 420, 628, 37, ORANGE);
  ellipse(434, 612, 52, 63, ORANGE_DARK, -0.35);
  ellipse(434, 612, 45, 56, ORANGE, -0.35);
  capsule(418, 578, 424, 612, 5, BROWN);
  capsule(448, 574, 450, 610, 5, BROWN);

  // The gripping paw, drawn last so it visibly holds the skeleton's tail.
  circle(698, 648, 44, ORANGE);
  capsule(680, 622, 686, 652, 5, BROWN);
  capsule(710, 620, 712, 650, 5, BROWN);
}

function drawScene(): void {
  rect(0, 0, SIZE, SIZE, WALL);
  rect(0, 838, SIZE, SIZE - 838, FLOOR);
  circle(440, 492, 348, GLOW); // saintly backdrop glow
  ellipse(440, 936, 330, 46, [16, 56, 52]); // rug shadow under the cat

  sparkle(168, 208, 30, GOLD);
  sparkle(724, 196, 24, GOLD);
  sparkle(806, 322, 18, GOLD);
  sparkle(116, 404, 18, GOLD);

  drawEmptyBowl();
  drawCat();

  // The halo, floating just above the ears, slightly too perfect.
  ring(440, 104, 148, 37, 30, GOLD_DARK, -0.05);
  ring(440, 104, 148, 37, 20, GOLD, -0.05);
  sparkle(268, 84, 20, GOLD);
  sparkle(620, 70, 16, GOLD);
}

drawScene();
const png = encodePng();

// Gate self-check: whole PNG, at most 1 MiB, 1024 x 1024.
if (png.length > 1_048_576) {
  throw new Error(`entry.png is ${png.length} bytes, over the 1 MiB gate`);
}
const outDir = process.env.OUTPUT_DIR ?? "/output";
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "entry.png"), png);
console.log(`wrote ${join(outDir, "entry.png")} (${png.length} bytes, ${SIZE}x${SIZE})`);
