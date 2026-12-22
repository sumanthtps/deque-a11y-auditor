import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const voiceOverApp = "/System/Library/CoreServices/VoiceOver.app";

async function runningVoiceOver() {
  try {
    const { stdout } = await exec("/usr/bin/pgrep", ["-x", "VoiceOver"], { timeout: 2000 });
    return new Set(stdout.trim().split("\n").filter(Boolean));
  } catch (error) {
    if (error.code === 1) return new Set();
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
    const detail = error.killed ? "The AppleScript request timed out." : "The AppleScript request failed.";
    throw new Error(`VoiceOver speech is unavailable. ${detail} Enable VoiceOver AppleScript control and allow automation for the launcher.`, { cause: error });
  }
}

async function currentVoiceOverPhrase() {
  try {
    return await lastVoiceOverPhrase();
  } catch (error) {
    if (!error.cause?.killed && !error.cause?.message?.includes("(-1712)")) throw error;
    return lastVoiceOverPhrase(8);
  }
}

// Guidepup joins all phrases for one action with a period and a space. Each part is kept on its own,
// so a match never spans two announcements, and the whole batch is kept too, because one message
// can itself hold sentences, such as "Report saved. Undo available."
export function splitBatches(entries) {
  return entries.flatMap((entry) => {
    const parts = entry.split(/\.\s+/u).map((part) => part.trim()).filter(Boolean);
    return parts.length > 1 ? [...parts, entry.trim()] : parts;
  });
}

// Keeps the longest phrases. Readers can report both one batch and its parts.
export function maximalPhrases(phrases) {
  const unique = [...new Set(phrases.map((phrase) => phrase.trim()).filter(Boolean))];
  return unique.filter((phrase) => !unique.some((other) => other !== phrase && other.includes(phrase)));
}

// VoiceOver answers "missing value" for an item without a text or a position.
export function parseCursor(raw) {
  const [text = "", bounds = "", phrase = "", app = ""] = raw.split("\u001f").map((part) => part.replace(/\bmissing value\b,?/g, "").replace(/^[\s,]+/, "").trim());
  const numbers = bounds.split(",").map((part) => (part.trim() ? Number(part) : NaN));
  const [left, top, right, bottom] = numbers;
  return { text: text || phrase, phrase, app: app.split(":").filter(Boolean).at(-1)?.replace(/\.app$/, "") ?? "", box: numbers.length === 4 && numbers.every(Number.isFinite) ? { left, top, right, bottom } : null };
}

async function cursorScript(body) {
  const { stdout } = await exec("/usr/bin/osascript", ["-e", `with timeout of 5 seconds
tell application "VoiceOver"
${body}
end tell
end timeout`], { timeout: 7000 });
  return stdout.replace(/\n$/, "");
}

function appleScriptVoiceOver() {
  let ownedPids = new Set();
  let previousPhrase = "";
  let phrases = [];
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
      let readinessError;
      while (Date.now() < deadline) {
        const pids = await runningVoiceOver();
        if (pids.size > 0) {
          if (!wasRunning) ownedPids = pids;
          try {
            await lastVoiceOverPhrase();
            return;
          } catch (error) {
            readinessError = error;
            if (/not authorized|not permitted|\(-1743\)/i.test(error.cause?.message ?? "")) throw error;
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
    async virtual(command) {
      const moves = { next: "right", previous: "left" };
      if (!moves[command]) throw new Error(`The AppleScript driver cannot run "${command}". Use --mac-driver guidepup for heading and landmark commands.`);
      await cursorScript(`tell vo cursor to move ${moves[command]}`);
    },
    captureDiagnostics() {
      return { mode: "last-phrase sampling", unchangedSamplesBeforeFirstChange: equalSamplesBeforeChange };
    },
    async press(page, key) {
      // Browser key events move native accessibility focus without mutating the DOM.
      await page.keyboard.press(key);
    },
  };
}

export async function createReader(platform, macDriver) {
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
    virtual: (command) => reader[command]({ capture: true }),
    press: (_page, key, capture) => reader.press(key, { capture }),
    // Guidepup gives no screen position for an item, so a read-through can compare text but not layout.
    positions: false,
    cursorNext: () => reader.next({ capture: true }),
  };
}
