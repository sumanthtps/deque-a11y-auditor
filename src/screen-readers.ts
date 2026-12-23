import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir, release } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { Page } from "playwright";
import type { Reader, ReaderSettings, ReaderSetup } from "./types.ts";
import { codeOf } from "./files.ts";

const exec = promisify(execFile);
const voiceOverApp = "/System/Library/CoreServices/VoiceOver.app";

async function runningVoiceOver() {
  try {
    const { stdout } = await exec("/usr/bin/pgrep", ["-x", "VoiceOver"], { timeout: 2000 });
    return new Set<string>(stdout.trim().split("\n").filter(Boolean));
  } catch (error) {
    if (codeOf(error) === "1") return new Set<string>();
    throw error;
  }
}

async function lastVoiceOverPhrase(seconds = 3) {
  try {
    const { stdout } = await exec("/usr/bin/osascript", [
      "-e", `with timeout of ${seconds} seconds
tell application "VoiceOver"
  with transaction
    return content of last phrase
  end transaction
end tell
end timeout`,
    ], { timeout: seconds * 1000 + 1500 });
    return stdout.trim();
  } catch (error) {
    const detail = (error as { killed?: boolean }).killed ? "The AppleScript request timed out." : "The AppleScript request failed.";
    throw new Error(`VoiceOver speech is unavailable. ${detail} Enable VoiceOver AppleScript control and allow automation for the launcher.`, { cause: error });
  }
}

async function currentVoiceOverPhrase() {
  try {
    return await lastVoiceOverPhrase();
  } catch (error) {
    const cause = (error as { cause?: { killed?: boolean; message?: string } }).cause;
    if (!cause?.killed && !cause?.message?.includes("(-1712)")) throw error;
    return lastVoiceOverPhrase(8);
  }
}

// Guidepup joins all phrases for one action with a period and a space. Each part is kept on its own,
// so a match never spans two announcements, and the whole batch is kept too, because one message
// can itself hold sentences, such as "Report saved. Undo available."
export function splitBatches(entries: string[]) {
  return entries.flatMap((entry: string) => {
    const parts = entry.split(/\.\s+/u).map((part: string) => part.trim()).filter(Boolean);
    return parts.length > 1 ? [...parts, entry.trim()] : parts;
  });
}

// Keeps the longest phrases. Readers can report both one batch and its parts.
export function maximalPhrases(phrases: string[]) {
  const unique = [...new Set(phrases.map((phrase: string) => phrase.trim()).filter(Boolean))];
  return unique.filter((phrase) => !unique.some((other) => other !== phrase && other.includes(phrase)));
}

// VoiceOver answers "missing value" for an item without a text or a position.
export function parseCursor(raw: string) {
  const [text = "", bounds = "", phrase = "", app = ""] = raw.split("\u001f").map((part: string) => part.replace(/\bmissing value\b,?/g, "").replace(/^[\s,]+/, "").trim());
  const numbers = bounds.split(",").map((part: string) => (part.trim() ? Number(part) : NaN));
  const [left, top, right, bottom] = numbers;
  return { text: text || phrase, phrase, app: app.split(":").filter(Boolean).at(-1)?.replace(/\.app$/, "") ?? "", box: numbers.length === 4 && numbers.every(Number.isFinite) ? { left, top, right, bottom } : null };
}

async function cursorScript(body: string) {
  const { stdout } = await exec("/usr/bin/osascript", ["-e", `with timeout of 5 seconds
tell application "VoiceOver"
${body}
end tell
end timeout`], { timeout: 7000 });
  return stdout.replace(/\n$/, "");
}

function appleScriptVoiceOver(): Reader {
  let ownedPids = new Set<string>();
  let previousPhrase = "";
  let phrases: string[] = [];
  let equalSamplesBeforeChange = 0;
  return {
    name: "voiceover",
    driver: "AppleScript",
    positions: true,
    captureKind: "last-phrase samples",
    async start() {
      const wasRunning = (await runningVoiceOver()).size > 0;
      if (!wasRunning) await exec("/usr/bin/open", ["-a", voiceOverApp], { timeout: 5000 });
      const deadline = Date.now() + 25000;
      let readinessError: unknown;
      while (Date.now() < deadline) {
        const pids = await runningVoiceOver();
        if (pids.size > 0) {
          if (!wasRunning) ownedPids = pids;
          try {
            await lastVoiceOverPhrase();
            return;
          } catch (error) {
            readinessError = error;
            if (/not authorized|not permitted|\(-1743\)/i.test((error as { cause?: Error }).cause?.message ?? "")) throw error;
          }
        }
        await delay(350);
      }
      throw new Error("VoiceOver did not become ready in the visible macOS desktop session.", { cause: readinessError });
    },
    async stop() {
      const running = await runningVoiceOver();
      for (const pid of ownedPids) {
        if (running.has(pid)) await exec("/bin/kill", ["-TERM", pid], { timeout: 2000 });
      }
      // A session that starts while VoiceOver is still closing would attach to the dying process.
      const deadline = Date.now() + 15000;
      while (ownedPids.size && Date.now() < deadline && [...await runningVoiceOver()].some((pid) => ownedPids.has(pid))) await delay(150);
      ownedPids = new Set();
    },
    async clearSpokenPhraseLog() {
      previousPhrase = await currentVoiceOverPhrase();
      phrases = [];
      equalSamplesBeforeChange = 0;
    },
    async spokenPhraseLog() {
      const phrase = await currentVoiceOverPhrase();
      if (phrase && phrase !== previousPhrase) {
        phrases.push(phrase);
        previousPhrase = phrase;
      } else if (!phrases.length && phrase) {
        equalSamplesBeforeChange++;
      }
      return [...phrases];
    },
    // Moves the VoiceOver cursor itself, as a person reading the page does. Keyboard focus may stay behind.
    async cursorNext() {
      await cursorScript("tell vo cursor to move right");
    },
    async cursorItem() {
      return parseCursor(await cursorScript(`set theText to ""
set theBounds to ""
set thePhrase to ""
set theApp to ""
try
set theApp to (path to frontmost application) as text
end try
try
set theText to text under cursor of vo cursor
end try
try
set theBox to bounds of vo cursor
set theBounds to (item 1 of theBox as text) & "," & (item 2 of theBox as text) & "," & (item 3 of theBox as text) & "," & (item 4 of theBox as text)
end try
try
set thePhrase to content of last phrase
end try
return theText & (character id 31) & theBounds & (character id 31) & thePhrase & (character id 31) & theApp`));
    },
    // VoiceOver's AppleScript dictionary moves the cursor by item only. Heading and landmark jumps need Guidepup.
    async virtual(command: string) {
      const moves: Record<string, string> = { next: "right", previous: "left" };
      if (!moves[command]) throw new Error(`The AppleScript driver cannot run "${command}". Use --mac-driver guidepup for heading and landmark commands.`);
      await cursorScript(`tell vo cursor to move ${moves[command]}`);
    },
    captureDiagnostics() {
      return { mode: "last-phrase sampling", unchangedSamplesBeforeFirstChange: equalSamplesBeforeChange };
    },
    async press(page: Page, key: string) {
      // Browser key events move native accessibility focus without mutating the DOM.
      await page.keyboard.press(key);
    },
  };
}

export async function createReader(platform: NodeJS.Platform, macDriver?: string): Promise<Reader> {
  if (platform === "darwin" && macDriver === "applescript") return appleScriptVoiceOver();
  if (!["darwin", "win32"].includes(platform)) {
    throw new Error("Native runs require a macOS or Windows desktop.");
  }
  const { voiceOver, nvda } = await import("@guidepup/guidepup");
  const reader = platform === "darwin" ? voiceOver : nvda;
  return {
    name: platform === "darwin" ? "voiceover" : "nvda",
    driver: "Guidepup",
    captureKind: platform === "win32" ? "event batches" : "last-phrase samples",
    start: () => reader.start(),
    stop: () => reader.stop(),
    clearSpokenPhraseLog: () => reader.clearSpokenPhraseLog(),
    async spokenPhraseLog() {
      return splitBatches(await reader.spokenPhraseLog());
    },
    // Guidepup names its commands after ours: next, previous, nextHeading, nextLandmark and so on.
    virtual: (command: string) => (reader[command as "next"] as (options: { capture: boolean }) => Promise<unknown>).call(reader, { capture: true }),
    press: (_page: Page, key: string, capture?: boolean) => reader.press(key, { capture }),
    // Guidepup gives no screen position for an item, so a read-through can compare text but not layout.
    positions: false,
    cursorNext: () => reader.next({ capture: true }),
  };
}

// The settings that change what a reader says: verbosity, hints, punctuation, and what it reports while
// reading. They are recorded with the versions, so a change between two machines or two runs shows as a
// change of setup and not as a change of the page.
const settingPattern = /verbos|hint|punctuat|symbol|announce|speak|report|rate|indicat|describe|tutorial/i;
// Keys that change by themselves (dates, counters, window places) would make every run look different.
const changingKeys = /date|time|last|count|window|position|frame|recent|uuid|identifier/i;
const nvdaSections = /^(?:speech|presentation|documentFormatting|virtualBuffers|keyboard|mouse)\./;
const fingerprint = (entries: [string, string][]) => createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 12);
const compact = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value) ?? "").slice(0, 80);

export function settingSummary(settings: unknown, pick = settingPattern): ReaderSettings | null {
  const entries: [string, string][] = [];
  const walk = (value: unknown, path: string) => {
    if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)) {
      for (const [key, inner] of Object.entries(value)) walk(inner, path ? `${path}.${key}` : key);
    } else if (pick.test(path) && !changingKeys.test(path.split(".").at(-1) ?? "")) entries.push([path, compact(value)]);
  };
  walk(settings ?? {}, "");
  entries.sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? { fingerprint: fingerprint(entries), count: entries.length, entries: entries.slice(0, 40) } : null;
}

async function output(file: string, args: string[]) {
  try {
    return (await exec(file, args, { timeout: 8000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
  } catch {
    return "";
  }
}

// Versions and settings of the machine, the reader, and its speech, for every report. Never throws: a value
// that cannot be read is left out.
export async function readerSetup(readerName: string, platform: NodeJS.Platform = process.platform): Promise<ReaderSetup> {
  const setup: ReaderSetup = { os: `${platform} ${release()}`, reader: readerName === "nvda" ? "NVDA" : readerName === "voiceover" ? "VoiceOver" : readerName, readerVersion: null, settings: null };
  if (platform === "darwin") {
    const macos = await output("/usr/bin/sw_vers", ["-productVersion"]);
    if (macos) setup.os = `macOS ${macos}`;
    setup.readerVersion = await output("/usr/bin/defaults", ["read", `${voiceOverApp}/Contents/Info.plist`, "CFBundleShortVersionString"]) || null;
    // VoiceOver keeps its preferences in a group container on recent macOS, where `defaults` may not reach.
    const files = [join(homedir(), "Library", "Group Containers", "group.com.apple.VoiceOver", "Library", "Preferences", "com.apple.VoiceOver4", "default.plist"),
      join(homedir(), "Library", "Preferences", "com.apple.VoiceOver4", "default.plist")];
    let xml = await output("/usr/bin/defaults", ["export", "com.apple.VoiceOver4/default", "-"]);
    for (const file of files) if (!xml) xml = await output("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", file]);
    if (xml) {
      try {
        const { default: plist } = await import("plist");
        setup.settings = settingSummary(plist.parse(xml));
      } catch {
        // An unreadable preferences file leaves the settings out.
      }
    }
  } else if (platform === "win32") {
    setup.os = `Windows ${release()}`;
    try {
      const { nvda } = await import("@guidepup/guidepup");
      setup.readerVersion = String(nvda.version ?? "").split("-").at(-1) || null;
      setup.settings = settingSummary(nvda.getSettings(), nvdaSections);
    } catch {
      // NVDA is not installed through Guidepup here.
    }
  }
  return setup;
}

// One line for a report header, such as "VoiceOver 10 on macOS 15.5, settings a1b2c3d4e5f6".
export function setupLine(setup: ReaderSetup | null | undefined) {
  if (!setup) return "";
  return `${setup.reader}${setup.readerVersion ? ` ${setup.readerVersion}` : ""} on ${setup.os}${setup.settings ? `, settings ${setup.settings.fingerprint}` : ""}`;
}

// What differs between two setups, in words, or null when they match.
export function setupChange(before: ReaderSetup | null | undefined, after: ReaderSetup | null | undefined) {
  if (!before || !after) return null;
  const changes = [];
  if (before.readerVersion !== after.readerVersion) changes.push(`${after.reader} ${before.readerVersion ?? "unknown"} to ${after.readerVersion ?? "unknown"}`);
  if (before.os !== after.os) changes.push(`${before.os} to ${after.os}`);
  if ((before.settings?.fingerprint ?? null) !== (after.settings?.fingerprint ?? null)) {
    const old = new Map(before.settings?.entries ?? []);
    const changed = (after.settings?.entries ?? []).filter(([key, value]) => old.has(key) && old.get(key) !== value).map(([key]) => key);
    changes.push(changed.length ? `settings changed: ${changed.slice(0, 5).join(", ")}` : "settings changed");
  }
  return changes.length ? changes.join("; ") : null;
}
