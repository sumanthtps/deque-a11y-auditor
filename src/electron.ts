// Audits an Electron desktop app: its windows are Chromium pages, so the page scan, the Tab and keyboard
// checks, the presses, and the screen reader passes all run on the app's window as they do on a site.
// Playwright drives the app through its Electron support (https://playwright.dev/docs/api/class-electron),
// which Playwright calls experimental and runs on Electron 32 and later.
//
// The auditor asks for a Browser. electronBrowser() gives it an object that behaves like one: each new
// context starts the app afresh (so pages do not affect each other, as each site page gets its own context),
// its first page is the app's first window, and closing the context quits that copy of the app.
//
//   --electron <app folder or main script>   or A11Y_ELECTRON_APP in .env
//   A11Y_ELECTRON_EXECUTABLE   a packaged app's own executable, in place of the electron binary
//   A11Y_ELECTRON_ARGS         more command line arguments for the app, separated by spaces
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { _electron } from "playwright";
import type { Browser, BrowserContext, ElectronApplication, Page } from "playwright";

export interface ElectronSetting {
  // The app folder or its main script, run with the electron binary. Empty for a packaged app.
  app: string | null;
  // The packaged app's executable, or the electron binary the app is run with.
  executable: string;
  args: string[];
}

// The setting from --electron or A11Y_ELECTRON_APP and A11Y_ELECTRON_EXECUTABLE, or null for a web run.
export function electronSetting(option: string | undefined, env: NodeJS.ProcessEnv = process.env): ElectronSetting | null {
  const app = option || env.A11Y_ELECTRON_APP || null;
  const packaged = env.A11Y_ELECTRON_EXECUTABLE || null;
  if (!app && !packaged) return null;
  const args = (env.A11Y_ELECTRON_ARGS ?? "").split(/\s+/).filter(Boolean);
  if (packaged) {
    if (!existsSync(packaged)) throw new Error(`A11Y_ELECTRON_EXECUTABLE names ${resolve(packaged)}, which does not exist.`);
    return { app: app ? resolve(app) : null, executable: resolve(packaged), args };
  }
  const path = resolve(app!);
  if (!existsSync(path)) throw new Error(`The Electron app ${path} does not exist. Give the app's folder (the one with its package.json) or its main script.`);
  return { app: path, executable: electronBinary(path), args };
}

// The electron binary the app itself depends on, or the auditor's own when the app has none.
export function electronBinary(app: string) {
  const folder = statSync(app).isDirectory() ? app : dirname(app);
  for (const from of [join(folder, "package.json"), import.meta.url]) {
    try {
      const binary = createRequire(from)("electron");
      if (typeof binary === "string" && existsSync(binary)) return binary;
    } catch {
      // Not installed here; try the next place.
    }
  }
  throw new Error(`No electron binary was found for ${app}. Run npm install in the app's folder, or set A11Y_ELECTRON_EXECUTABLE to the app's packaged executable.`);
}

// What the run says it tested, in place of the browser's name and version.
export const electronLabel = (version: string) => `Electron ${version}`;

// The words a screen reader reports for the app in front: "Electron" for an app run from source, or the
// packaged app's name. Used where a reader must stay on the app's window.
export function frontAppPattern(setting: ElectronSetting | null) {
  if (!setting) return /chrom/i;
  const names = ["chrom", "electron", ...[setting.executable, setting.app].filter(Boolean).map((path) => path!.split(/[\\/]/).filter(Boolean).find((part) => /\.app$/i.test(part))?.replace(/\.app$/i, "") ?? "")]
    .filter(Boolean).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(names.join("|"), "i");
}

// One running copy of the app: started fresh, with its own empty profile, so saved settings and sign-ins
// from earlier copies, or from the person's own use of the app, do not carry over.
export async function launchElectron(setting: ElectronSetting, { timeout = 30000 } = {}) {
  const profile = await mkdtemp(join(tmpdir(), "a11y-electron-"));
  const args = [...(setting.app ? [setting.app] : []), `--user-data-dir=${profile}`, ...setting.args];
  let app: ElectronApplication;
  try {
    app = await _electron.launch({ executablePath: setting.executable, args, timeout, env: { ...process.env, ELECTRON_ENABLE_LOGGING: "0" } as Record<string, string> });
  } catch (error) {
    await rm(profile, { recursive: true, force: true }).catch(() => {});
    const message = error instanceof Error ? error.message : String(error);
    // A packaged app built with the EnableNodeCliInspectArguments fuse off refuses the debugging switches automation needs.
    throw new Error(`The Electron app did not start under automation: ${message.split("\n")[0]} If the app is packaged with the EnableNodeCliInspectArguments fuse turned off, use a test build with that fuse on.`, { cause: error });
  }
  const window = await app.firstWindow({ timeout });
  await window.waitForLoadState("domcontentloaded", { timeout }).catch(() => {});
  return {
    app, window, profile,
    async close() {
      await app.close().catch(() => {});
      await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    },
  };
}

type Launched = Awaited<ReturnType<typeof launchElectron>>;

// The address of the app's first window, which the scan treats as the page to test.
export async function electronStart(setting: ElectronSetting) {
  const launched = await launchElectron(setting);
  try {
    const [url, title, version] = await Promise.all([launched.window.url(), launched.window.title().catch(() => ""), launched.app.evaluate(() => process.versions.electron).catch(() => "")]);
    return { url, title, version };
  } finally {
    await launched.close();
  }
}

// A context whose first page is the app's first window. A second page, which a site run opens for a
// popup check, is refused, because an app has the windows it makes and no more.
function appContext(launched: Launched, closing: Set<Launched>): BrowserContext {
  const context = launched.app.context();
  let given = false;
  return new Proxy(context, {
    get(target, name, receiver) {
      if (name === "newPage") {
        return async (): Promise<Page> => {
          if (given) throw new Error("An Electron app gives the auditor its first window only. Open other windows from inside the app.");
          given = true;
          return launched.window;
        };
      }
      if (name === "close") {
        return async () => {
          closing.delete(launched);
          await launched.close();
        };
      }
      // Electron windows take no storage state, locale, or permission prompts the way a browser does.
      if (name === "grantPermissions" || name === "setGeolocation") return async () => {};
      const value = Reflect.get(target, name, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

// A stand-in for a Browser that starts the app for each context. version() names Electron's version.
export async function electronBrowser(setting: ElectronSetting): Promise<Browser & { electron: true }> {
  const open = new Set<Launched>();
  const { version } = await electronStart(setting);
  const newContext = async () => {
    const launched = await launchElectron(setting);
    open.add(launched);
    return appContext(launched, open);
  };
  const stand = {
    electron: true as const,
    version: () => version || "unknown",
    browserType: () => ({ name: () => "electron" }),
    isConnected: () => true,
    contexts: () => [...open].map((launched) => launched.app.context()),
    newContext,
    async newPage() {
      return (await newContext()).newPage();
    },
    async close() {
      await Promise.all([...open].map((launched) => launched.close()));
      open.clear();
    },
    on: () => stand, off: () => stand, once: () => stand,
  };
  return stand as unknown as Browser & { electron: true };
}

export const isElectron = (browser: unknown): browser is Browser & { electron: true } => Boolean((browser as { electron?: boolean } | null)?.electron);
