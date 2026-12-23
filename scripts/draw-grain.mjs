/**
 * Draws the texture of the themes: a tile of light and dark points, the same on every run.
 *
 *   node scripts/draw-grain.mjs
 *
 * Over the dark colours of Trama, what the light points add is what the dark ones take away, so the
 * texture does not change how light a surface is.
 */
import { writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const SIZE = 128;
/** How opaque the strongest point is. Black needs more, because the surfaces are almost black. */
const LIGHT = 0.07;
const DARK = 0.42;

let state = 0x5472616d;
/** A small generator of numbers with a seed (xorshift), from 0 to 1. */
function random() {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return (state >>> 0) / 2 ** 32;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
}

const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
// 8 bits, grey with transparency.
header.set([8, 4], 8);

const rows = Buffer.alloc(SIZE * (1 + SIZE * 2));
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const isLight = random() < 0.5;
    const at = y * (1 + SIZE * 2) + 1 + x * 2;
    rows[at] = isLight ? 255 : 0;
    rows[at + 1] = Math.round(random() * (isLight ? LIGHT : DARK) * 255);
  }
}

writeFileSync(
  new URL("../apps/desktop/src/styles/grain.png", import.meta.url),
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]),
);
