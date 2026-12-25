// Full-page screenshots and the focus order map: every focused element framed, numbered, and joined
// to the next by an arrow. The map goes in the report. The AI gets smaller views cut from it.
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { decodePng, encodePng } from "./png.ts";
import type { Image, Rect, Rgb } from "./png.ts";
import type { Box } from "./types.ts";

// One numbered stop on a focus map, in image pixels.
export interface MapPoint {
  number: number;
  box?: Box | null;
  jump?: boolean;
}

export type FocusMapRecorder = ReturnType<typeof focusMapRecorder>;

interface Segment {
  key: string | null;
  url?: string;
  dialog: string | null;
  image: Image | null;
  steps: number[];
}
type Point = { x: number; y: number };
import { segmentKey, stepContext } from "./sequence.ts";
import { screenshotMasks, screenshotStyle } from "./evidence.ts";
import type { BrowserContext, Page } from "playwright";
import type { Check, NavStep, Run, Step, StepContext } from "./types.ts";
import { messageOf } from "./files.ts";

// 3x5 digits, one row per string.
const digits: Record<string, string[]> = {
  0: ["111", "101", "101", "101", "111"], 1: ["010", "110", "010", "010", "111"], 2: ["111", "001", "111", "100", "111"],
  3: ["111", "001", "111", "001", "111"], 4: ["101", "101", "111", "001", "001"], 5: ["111", "100", "111", "001", "111"],
  6: ["111", "100", "111", "101", "111"], 7: ["111", "001", "010", "010", "010"], 8: ["111", "101", "111", "101", "111"],
  9: ["111", "101", "111", "001", "111"],
};
const white: Rgb = [255, 255, 255];
export const mapColors: Record<"frame" | "arrow" | "badge" | "jump", Rgb> = { frame: [37, 99, 190], arrow: [214, 60, 0], badge: [20, 20, 20], jump: [208, 28, 28] };

function dot({ width, height, pixels }: Image, x: number, y: number, color: Rgb) {
  x = Math.round(x);
  y = Math.round(y);
  if (x >= 0 && y >= 0 && x < width && y < height) pixels.set(color, (y * width + x) * 3);
}

export function fillRect(image: Image, { x, y, width, height }: Rect, color: Rgb) {
  for (let row = Math.max(0, y); row < Math.min(image.height, y + height); row++) {
    for (let column = Math.max(0, x); column < Math.min(image.width, x + width); column++) dot(image, column, row, color);
  }
}

export function strokeRect(image: Image, { x, y, width, height }: Rect, color: Rgb, thickness = 3) {
  fillRect(image, { x, y, width, height: thickness }, color);
  fillRect(image, { x, y: y + height - thickness, width, height: thickness }, color);
  fillRect(image, { x, y, width: thickness, height }, color);
  fillRect(image, { x: x + width - thickness, y, width: thickness, height }, color);
}

export function line(image: Image, from: Point, to: Point, color: Rgb, thickness = 3) {
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y)));
  const half = Math.floor(thickness / 2);
  for (let index = 0; index <= steps; index++) {
    const x = from.x + ((to.x - from.x) * index) / steps;
    const y = from.y + ((to.y - from.y) * index) / steps;
    for (let dy = -half; dy <= half; dy++) for (let dx = -half; dx <= half; dx++) dot(image, x + dx, y + dy, color);
  }
}

export function arrow(image: Image, from: Point, to: Point, color: Rgb, thickness = 3) {
  line(image, from, to, color, thickness);
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  for (const side of [-0.5, 0.5]) {
    line(image, to, { x: to.x - 14 * Math.cos(angle + side), y: to.y - 14 * Math.sin(angle + side) }, color, thickness);
  }
}

// A dark box with the number in white, scale pixels per font dot.
export function badge(image: Image, x: number, y: number, number: number, color = mapColors.badge, scale = 3) {
  const text = String(number);
  const width = text.length * 4 * scale + scale * 2;
  const height = 5 * scale + scale * 4;
  const left = Math.max(0, Math.min(image.width - width, Math.round(x)));
  const top = Math.max(0, Math.min(image.height - height, Math.round(y)));
  fillRect(image, { x: left, y: top, width, height }, color);
  [...text].forEach((char, position) => {
    digits[char].forEach((row, rowIndex) => [...row].forEach((on, column) => {
      if (on === "1") fillRect(image, { x: left + scale * 2 + position * 4 * scale + column * scale, y: top + scale * 2 + rowIndex * scale, width: scale, height: scale }, white);
    }));
  });
  return { x: left, y: top, width, height };
}

const center = (box: Box) => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 });

// Where an arrow from one box to the next leaves and arrives: on each box's edge, not its middle.
function edgePoint(box: Box, toward: Point) {
  const middle = center(box);
  const dx = toward.x - middle.x;
  const dy = toward.y - middle.y;
  const halfWidth = (box.right - box.left) / 2;
  const halfHeight = (box.bottom - box.top) / 2;
  const scale = Math.min(dx ? halfWidth / Math.abs(dx) : Infinity, dy ? halfHeight / Math.abs(dy) : Infinity, 1);
  return { x: middle.x + dx * scale, y: middle.y + dy * scale };
}

// points: [{ number, box: { left, top, right, bottom } in image pixels, jump }], in the order focus visited them.
export function drawFocusMap(image: Image, points: MapPoint[]) {
  const shown = points.filter((point): point is MapPoint & { box: Box } => Boolean(point.box));
  shown.forEach((point, index: number) => {
    const next = shown[index + 1];
    if (!next) return;
    const from = edgePoint(point.box, center(next.box));
    const to = edgePoint(next.box, center(point.box));
    arrow(image, from, to, next.jump ? mapColors.jump : mapColors.arrow, 3);
  });
  for (const point of shown) {
    const { left, top, right, bottom } = point.box;
    strokeRect(image, { x: Math.round(left) - 3, y: Math.round(top) - 3, width: Math.round(right - left) + 6, height: Math.round(bottom - top) + 6 }, point.jump ? mapColors.jump : mapColors.frame, 3);
  }
  // Numbers go on top so arrows never hide them. Several steps on one element share a badge row.
  const placed = new Map<string, number>();
  for (const point of shown) {
    const key = `${Math.round(point.box.left)},${Math.round(point.box.top)}`;
    const offset = placed.get(key) ?? 0;
    const drawn = badge(image, point.box.left - 3 + offset, point.box.top - 26, point.number, point.jump ? mapColors.jump : mapColors.badge);
    placed.set(key, offset + drawn.width + 2);
  }
  return image;
}

// The reading order map: each item the screen reader read framed and numbered in the order it was read. No arrows,
// because a page has hundreds of items; a red frame and number mark an item read after one below or after it.
export function drawReadingMap(image: Image, points: MapPoint[]) {
  const shown = points.filter((point): point is MapPoint & { box: Box } => Boolean(point.box));
  for (const point of shown) {
    const { left, top, right, bottom } = point.box;
    strokeRect(image, { x: Math.round(left) - 2, y: Math.round(top) - 2, width: Math.round(right - left) + 4, height: Math.round(bottom - top) + 4 }, point.jump ? mapColors.jump : mapColors.frame, 2);
  }
  // Numbers never cover each other: each goes in the first free spot above the box, then along its top edge.
  const scale = 3;
  const taken: Rect[] = [];
  const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  for (const point of shown) {
    const width = String(point.number).length * 4 * scale + scale * 2;
    const height = 9 * scale;
    const { left, top, right } = point.box;
    const spots: Rect[] = [];
    for (let step = 0; step < 8; step++) spots.push({ x: left - 2 + step * (width + 2), y: top - height - 2, width, height });
    for (let step = 0; step < 8; step++) spots.push({ x: left + step * (width + 2), y: top, width, height });
    spots.push({ x: right - width, y: top - height - 2, width, height });
    const fits = (spot: Rect) => spot.x >= 0 && spot.y >= 0 && spot.x + spot.width <= image.width && !taken.some((other) => overlaps(spot, other));
    const spot = spots.find(fits) ?? spots[0];
    const drawn = badge(image, spot.x, spot.y, point.number, point.jump ? mapColors.jump : mapColors.badge, scale);
    taken.push(drawn);
  }
  return image;
}

// Shrinks by averaging blocks, so text stays as readable as the size allows.
export function downscale(image: Image, maxSide: number): Image {
  const factor = Math.max(image.width, image.height) / maxSide;
  if (factor <= 1) return image;
  const width = Math.max(1, Math.floor(image.width / factor));
  const height = Math.max(1, Math.floor(image.height / factor));
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [x0, x1] = [Math.floor(x * factor), Math.min(image.width, Math.ceil((x + 1) * factor))];
      const [y0, y1] = [Math.floor(y * factor), Math.min(image.height, Math.ceil((y + 1) * factor))];
      const sum = [0, 0, 0];
      for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) for (let c = 0; c < 3; c++) sum[c] += image.pixels[(sy * image.width + sx) * 3 + c];
      const count = (x1 - x0) * (y1 - y0);
      for (let c = 0; c < 3; c++) pixels[(y * width + x) * 3 + c] = Math.round(sum[c] / count);
    }
  }
  return { width, height, pixels };
}

// A view of the map around a group of boxes, at least minWidth by minHeight, kept inside the image.
export function viewAround(image: Image, boxes: (Box | null | undefined)[], { margin = 60, minWidth = 640, minHeight = 400 } = {}): Rect | null {
  const shown = boxes.filter((box): box is Box => Boolean(box));
  if (!shown.length) return null;
  let left = Math.min(...shown.map((box) => box.left)) - margin;
  let top = Math.min(...shown.map((box) => box.top)) - margin - 26;
  let right = Math.max(...shown.map((box) => box.right)) + margin;
  let bottom = Math.max(...shown.map((box) => box.bottom)) + margin;
  if (right - left < minWidth) [left, right] = [(left + right - minWidth) / 2, (left + right + minWidth) / 2];
  if (bottom - top < minHeight) [top, bottom] = [(top + bottom - minHeight) / 2, (top + bottom + minHeight) / 2];
  const x = Math.max(0, Math.floor(left));
  const y = Math.max(0, Math.floor(top));
  const width = Math.min(image.width, Math.ceil(right)) - x;
  const height = Math.min(image.height, Math.ceil(bottom)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

// Scrolls once through the page so lazy content loads, then returns to where it was and takes one
// full-page image. Chromium draws fixed and sticky headers once, at their place for the top of the page.
export async function takeOverview(page: Page, { maxScrolls = 30, scroll = true } = {}) {
  const start = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
  try {
    for (let index = 0; scroll && index < maxScrolls; index++) {
      const done = await page.evaluate(() => {
        const before = scrollY;
        scrollBy(0, innerHeight * 0.9);
        return scrollY === before || scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
      });
      await page.waitForTimeout(120);
      if (done) break;
    }
  } finally {
    await page.evaluate(({ x, y }) => scrollTo(x, y), start).catch(() => {});
  }
  const bytes = await page.screenshot({ fullPage: true, timeout: 15_000, scale: "css", mask: screenshotMasks(page), maskColor: "#9aa5ab", style: screenshotStyle });
  return decodePng(bytes);
}

// Keeps the full-page shots for one journey. A new page, or a dialog opening or closing, starts a new
// segment with a fresh full-page shot, so each map shows the page the way it looked for those steps.
export function focusMapRecorder(page: Page, { enabled = true, log = () => {} }: { enabled?: boolean; log?: (message: string) => void } = {}) {
  const segments: Segment[] = [];
  // Only the first shot scrolls to load lazy content. Later shots come mid-journey, often with a menu or
  // dialog open, and scrolling then could close it and change the journey being audited.
  async function open(context: StepContext | null | undefined, scroll: boolean) {
    let image: Image | null = null;
    try {
      image = await takeOverview(page, { scroll });
    } catch (error) {
      log(`Full-page screenshot failed: ${messageOf(error)}`);
    }
    segments.push({ key: segmentKey(context), url: context?.url, dialog: context?.dialog?.name ?? null, image, steps: [] });
  }
  return {
    segments,
    async start() {
      if (enabled) await open(await stepContext(page), true);
    },
    async step(entry: NavStep) {
      if (!enabled || !entry.context?.focused) return;
      if (!segments.length || segments.at(-1)?.key !== segmentKey(entry.context)) await open(entry.context, false);
      segments.at(-1)?.steps.push(entry.number);
    },
    // Draws the maps, writes them next to the step screenshots, and records where each step's box sits on its map.
    async save(report: Run, reportPath: string) {
      if (!enabled || report.evidenceMode === "restricted") return;
      const flagged = new Set(report.checks.filter((check) => check.id === "sequence-direction").map((check) => check.step));
      const folder = `${basename(reportPath, ".json")}-screenshots/${report.runId}`;
      await mkdir(join(dirname(reportPath), folder), { recursive: true });
      const maps: NonNullable<Run["focusMap"]> = report.focusMap = [];
      for (const segment of segments) {
        if (!segment.image || !segment.steps.length) continue;
        const points = segment.steps.map((number): MapPoint => {
          const entry = report.navigation.find((step: NavStep) => step.number === number);
          const box = entry?.context?.box;
          if (box) entry.mapBox = box;
          return { number, box, jump: flagged.has(number) };
        });
        drawFocusMap(segment.image, points);
        const number = maps.length + 1;
        const file = `${folder}/focus-map-${number}.png`;
        await writeFile(join(dirname(reportPath), file), encodePng(segment.image));
        maps.push({ segment: number, url: segment.url ?? "", dialog: segment.dialog, image: file, steps: segment.steps, width: segment.image.width, height: segment.image.height });
      }
    },
  };
}
