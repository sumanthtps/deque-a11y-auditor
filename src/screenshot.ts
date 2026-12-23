import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { decodePng, encodePng } from "./png.ts";
import type { Image } from "./png.ts";

// With redaction on, every screenshot that goes into a report or a download is pixelated, so page text
// cannot be read. This happens to the pixels themselves, so the person who gets the report cannot undo it.
let redaction = false;
export function setRedaction(on: unknown) {
  redaction = Boolean(on);
}

export function pixelate(image: Image, block = 12) {
  const { width, height, pixels } = image;
  for (let top = 0; top < height; top += block) {
    for (let left = 0; left < width; left += block) {
      const sum = [0, 0, 0];
      let count = 0;
      for (let y = top; y < Math.min(height, top + block); y++) for (let x = left; x < Math.min(width, left + block); x++) {
        for (let c = 0; c < 3; c++) sum[c] += pixels[(y * width + x) * 3 + c];
        count++;
      }
      const color = sum.map((value) => Math.round(value / count));
      for (let y = top; y < Math.min(height, top + block); y++) for (let x = left; x < Math.min(width, left + block); x++) pixels.set(color, (y * width + x) * 3);
    }
  }
  return image;
}

export async function readScreenshot(source: string, screenshot: string) {
  const root = await realpath(dirname(resolve(source)));
  const file = await realpath(resolve(root, screenshot));
  const inside = relative(root, file);
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside) || !file.endsWith(".png")) {
    throw new Error("Screenshot must be a PNG inside the report directory.");
  }
  const bytes = await readFile(file);
  if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("Invalid PNG.");
  return redaction ? encodePng(pixelate(decodePng(bytes))) : bytes;
}
