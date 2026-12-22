import { crc32, deflateSync, inflateSync } from "node:zlib";

const signature = Buffer.from("89504e470d0a1a0a", "hex");

// An 8-bit RGB image, three bytes a pixel, row by row.
export interface Image {
  width: number;
  height: number;
  pixels: Buffer;
}

// A rectangle in pixels.
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Rgb = [number, number, number];

// Reads the 8-bit RGB and RGBA images that browsers produce.
export function decodePng(bytes: Buffer): Image {
  if (!bytes.subarray(0, 8).equals(signature)) throw new Error("Invalid PNG.");
  const parts: Buffer[] = [];
  let width = 0;
  let height = 0;
  let channels: number | undefined;
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = ({ 2: 3, 6: 4 } as Record<number, number>)[data[9]];
      if (data[8] !== 8 || !channels || data[12] !== 0) throw new Error("Unsupported PNG format.");
    } else if (type === "IDAT") parts.push(data);
    offset += length + 12;
  }
  if (!channels) throw new Error("Invalid PNG: no IHDR chunk.");
  if (!channels) throw new Error("Invalid PNG: no IHDR chunk.");
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const left = x >= channels ? rows[at - channels] : 0;
      const up = y ? rows[at - stride] : 0;
      const corner = y && x >= channels ? rows[at - stride - channels] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
        predicted = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      rows[at] = raw[y * (stride + 1) + 1 + x] + predicted;
    }
  }
  const pixels = Buffer.alloc(width * height * 3);
  for (let index = 0; index < width * height; index++) rows.copy(pixels, index * 3, index * channels, index * channels + 3);
  return { width, height, pixels };
}

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const result = Buffer.alloc(body.length + 8);
  result.writeUInt32BE(data.length, 0);
  body.copy(result, 4);
  result.writeUInt32BE(crc32(body), body.length + 4);
  return result;
}

export function encodePng({ width, height, pixels }: Image) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  // Per row, keep whichever of no filter, Sub, or Up leaves the smallest differences. This compresses far better.
  const rows = [Buffer.alloc(stride), Buffer.alloc(stride), Buffer.alloc(stride)];
  for (let y = 0; y < height; y++) {
    const cost = [0, 0, 0];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const value = pixels[at];
      const deltas = [value, value - (x >= 3 ? pixels[at - 3] : 0) & 255, value - (y ? pixels[at - stride] : 0) & 255];
      for (let filter = 0; filter < 3; filter++) {
        rows[filter][x] = deltas[filter];
        cost[filter] += Math.min(deltas[filter], 256 - deltas[filter]);
      }
    }
    const best = cost.indexOf(Math.min(...cost));
    raw[y * (stride + 1)] = best;
    rows[best].copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export function crop({ width, pixels }: Image, box: Rect): Image {
  const result = Buffer.alloc(box.width * box.height * 3);
  for (let y = 0; y < box.height; y++) {
    const start = ((box.y + y) * width + box.x) * 3;
    pixels.copy(result, y * box.width * 3, start, start + box.width * 3);
  }
  return { width: box.width, height: box.height, pixels: result };
}

// Draws the frame inside the edges of the box.
export function drawFrame({ width, pixels }: Image, box: Rect, color: Rgb, thickness: number) {
  for (let y = box.y; y < box.y + box.height; y++) {
    for (let x = box.x; x < box.x + box.width; x++) {
      const edge = Math.min(x - box.x, box.x + box.width - 1 - x, y - box.y, box.y + box.height - 1 - y);
      if (edge < thickness) pixels.set(color, (y * width + x) * 3);
    }
  }
}
