import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

export async function writeText(file, contents, mode) {
  const path = resolve(file);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { encoding: "utf8", mode, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return path;
}

export function writeJson(file, value, mode) {
  return writeText(file, `${JSON.stringify(value, null, 2)}\n`, mode);
}

export function supportedUrl(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Use an HTTP or HTTPS URL without embedded credentials.");
  }
  return url;
}

// The site root that relative addresses start from, from BASE_URL. A path that starts with "/" is taken from
// the site's root; any other relative path from BASE_URL itself, as if BASE_URL ended with "/".
export function baseUrl(env = process.env) {
  if (!env.BASE_URL) return null;
  const base = supportedUrl(env.BASE_URL);
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  base.search = "";
  base.hash = "";
  return base;
}

// An address from an option, a case file, or a suite file: absolute, or relative to BASE_URL.
export function targetUrl(value, env = process.env) {
  if (!value) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return supportedUrl(value);
  const base = baseUrl(env);
  if (!base) throw new Error(`"${value}" is a relative address: set BASE_URL to the site's address, or give a full http or https address.`);
  return supportedUrl(new URL(value, base).href);
}
