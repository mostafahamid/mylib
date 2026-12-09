// Generates launcher icons (PNG) without any image library.
// Run: bun android/make_icons.js
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return (buf) => {
    let c = -1;
    for (const b of buf) c = t[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
})();

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(CRC(body));
  return Buffer.concat([len, body, crc]);
}

function png(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function render(size) {
  const SS = 3;
  const S = size * SS;
  const px = Buffer.alloc(S * S * 4);
  const r = S * 0.24; // rounded-rect radius
  const cx = S / 2;
  const cy = S / 2;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      // rounded square mask
      const dx = Math.max(r - x, x - (S - 1 - r), 0);
      const dy = Math.max(r - y, y - (S - 1 - r), 0);
      const dist = Math.sqrt(dx * dx + dy * dy);
      const alpha = Math.max(0, Math.min(1, (r - dist) / 1.5));
      if (alpha <= 0) continue;

      // amber gradient background
      const t = Math.min(1, Math.max(0, (x / S) * 0.55 + (y / S) * 0.45));
      let R = 255 - t * 40;
      let G = 176 - t * 69;
      let B = 32 + t * 21;

      // film-strip perforations on both edges
      const strip = S * 0.085;
      const inStrip = x < strip || x > S - strip;
      if (inStrip) {
        const holeH = S * 0.075;
        const gap = S * 0.145;
        const phase = (y % gap) / gap;
        const centered = Math.abs(phase - 0.5) < 0.28;
        if (centered && Math.abs(y - cy) > holeH * 0.2) {
          R = 16; G = 18; B = 22;
        }
      }

      // dark play triangle in the middle
      const tx = (x - (cx - S * 0.115)) / (S * 0.30);
      const ty = (y - cy) / (S * 0.36);
      if (tx >= 0 && tx <= 1 && Math.abs(ty) <= 1 - tx) {
        const edge = 1 - tx - Math.abs(ty);
        const k = Math.max(0, Math.min(1, edge * 22));
        R = R * (1 - k) + 16 * k;
        G = G * (1 - k) + 18 * k;
        B = B * (1 - k) + 22 * k;
      }

      px[i] = R | 0;
      px[i + 1] = G | 0;
      px[i + 2] = B | 0;
      px[i + 3] = (alpha * 255) | 0;
    }
  }

  // downscale with box filter
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r0 = 0, g0 = 0, b0 = 0, a0 = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = ((y * SS + sy) * S + (x * SS + sx)) * 4;
          const a = px[i + 3] / 255;
          r0 += px[i] * a;
          g0 += px[i + 1] * a;
          b0 += px[i + 2] * a;
          a0 += a;
        }
      }
      const n = SS * SS;
      const o = (y * size + x) * 4;
      out[o] = a0 > 0 ? (r0 / a0) | 0 : 0;
      out[o + 1] = a0 > 0 ? (g0 / a0) | 0 : 0;
      out[o + 2] = a0 > 0 ? (b0 / a0) | 0 : 0;
      out[o + 3] = ((a0 / n) * 255) | 0;
    }
  }
  return png(size, size, out);
}

const buckets = [
  ["mdpi", 48],
  ["hdpi", 72],
  ["xhdpi", 96],
  ["xxhdpi", 144],
  ["xxxhdpi", 192],
];

for (const [bucket, size] of buckets) {
  const dir = path.join("android", "res", `mipmap-${bucket}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "ic_launcher.png");
  fs.writeFileSync(file, render(size));
  console.log("wrote", file, fs.statSync(file).size + "B");
}
