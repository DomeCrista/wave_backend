// Icona della webapp (WI-145): la «W» del logo del sito su un fondo a sfumatura, rasterizzata qui in PNG senza librerie.
// Quadrato pieno (iOS arrotonda da sé gli angoli); la W sta dentro l'80 % centrale, quindi va bene anche come icona «maskable».
import zlib from 'node:zlib';

const STROKE = [[.25, .33], [.37, .69], [.5, .43], [.63, .69], [.75, .33]];
const WIDTH = .085, SAMPLES = 3;
const TOP = [18, 136, 154], BOTTOM = [66, 114, 215];

function segmentDistance(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
const inStroke = (x, y) => STROKE.slice(1).some((p, i) => segmentDistance(x, y, STROKE[i], p) <= WIDTH / 2);

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = bytes => { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** PNG (RGBA) of the icon, `size` × `size` pixels. Deterministic: the same bytes at every build. */
export function iconPng(size) {
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    rows[row] = 0;
    for (let x = 0; x < size; x++) {
      const g = (x + y) / (2 * (size - 1));
      let cover = 0;
      for (let sy = 0; sy < SAMPLES; sy++) for (let sx = 0; sx < SAMPLES; sx++)
        if (inStroke((x + (sx + .5) / SAMPLES) / size, (y + (sy + .5) / SAMPLES) / size)) cover++;
      const a = cover / (SAMPLES * SAMPLES), o = row + 1 + x * 4;
      for (let c = 0; c < 3; c++) rows[o + c] = Math.round((TOP[c] + (BOTTOM[c] - TOP[c]) * g) * (1 - a) + 255 * a);
      rows[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = ihdr[11] = ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(rows, {level: 9})), chunk('IEND', Buffer.alloc(0))]);
}
