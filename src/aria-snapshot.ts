// The page's accessibility tree, as Playwright writes it (roles, names, and states as YAML), kept in a
// file and compared on later runs. A change is not a bug by itself: it is something to look at, such as
// a button that lost its name or a heading that changed level.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Page } from "playwright";

// Lines removed and added, in order, from a longest-common-subsequence walk.
export function lineDiff(before: string, after: string) {
  const a = before.split("\n");
  const b = after.split("\n");
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const lines: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
    else if (j < b.length && (i === a.length || table[i][j + 1] >= table[i + 1][j])) lines.push(`+ ${b[j++]}`);
    else lines.push(`- ${a[i++]}`);
  }
  return lines;
}

export async function ariaTree(page: Page) {
  return (await page.locator("body").ariaSnapshot({ timeout: 10000 })).trim();
}

// Compares the page with the saved tree. The first run saves it; update replaces it.
export async function checkAriaSnapshot(page: Page, file: string, { update = false } = {}) {
  // Git on Windows can check the file out with CRLF line endings, so both sides use LF.
  const now = (await ariaTree(page)).replace(/\r\n/g, "\n");
  const saved = await readFile(file, "utf8").then((text) => text.replace(/\r\n/g, "\n").trim(), () => null);
  if (saved === null || update) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${now}\n`);
    return { created: saved === null, updated: saved !== null, changes: [], tree: now };
  }
  return { created: false, updated: false, changes: saved === now ? [] : lineDiff(saved, now), tree: now };
}
