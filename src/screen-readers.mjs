import { execFile, spawn } from "node:child_process";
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

// One long-lived osascript reads VoiceOver's last phrase every 40 ms and prints each change. Starting
// osascript for every sample takes long enough that VoiceOver can replace a short phrase, such as
// "Entering table", before it is read. AppleScript compares text without case unless told to, so the
// loop considers case, and each phrase is put on one line so that a line is a phrase.
const streamScript = `on run
log "READY"
set previousPhrase to ""
repeat
  set currentPhrase to previousPhrase
  try
    with timeout of 3 seconds
      tell application "VoiceOver" to set currentPhrase to content of last phrase
    end timeout
  end try
  if currentPhrase is missing value then set currentPhrase to ""
  considering case
    set changed to currentPhrase is not previousPhrase
  end considering
  if changed then
    set previousPhrase to currentPhrase
    set AppleScript's text item delimiters to {return, linefeed}
    set parts to text items of currentPhrase
    set AppleScript's text item delimiters to " "
    log "PHRASE:" & (parts as text)
    set AppleScript's text item delimiters to ""
  end if
  delay 0.04
end repeat
end run`;

// Starts the stream and waits for it to answer. Returns null when it does not, so sampling takes over.
export async function startPhraseStream({ run = () => spawn("/usr/bin/osascript", ["-e", streamScript], { stdio: ["ignore", "ignore", "pipe"] }), waitMs = 4000 } = {}) {
  const child = run();
  const lines = [];
  let buffer = "";
  let ready = false;
  let alive = true;
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line === "READY") ready = true;
      else if (line.startsWith("PHRASE:")) lines.push(line.slice(7).trim());
    }
  });
  child.on("exit", () => { alive = false; });
  child.on("error", () => { alive = false; });
  const deadline = Date.now() + waitMs;
  while (!ready && alive && Date.now() < deadline) await delay(50);
  const stream = { lines, get alive() { return alive; }, stop() { if (alive) child.kill("SIGTERM"); } };
  if (!ready) {
    stream.stop();
    return null;
  }
  return stream;
}

// The phrases since a mark, with the empty phrase and repeats next to each other left out.
export function phrasesSince(lines, mark) {
  return lines.slice(mark).filter((phrase, index, list) => phrase && phrase !== list[index - 1]);
}

function appleScriptVoiceOver() {
  let ownedPids = new Set();
  let previousPhrase = "";
  let phrases = [];
  let equalSamplesBeforeChange = 0;
  // A11Y_VO_SAMPLER=spawn keeps the older sampling, one osascript per sample.
  let stream = null;
  let mark = 0;
  const streaming = () => stream?.alive;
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
            if (process.env.A11Y_VO_SAMPLER !== "spawn") stream = await startPhraseStream();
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
      stream?.stop();
      stream = null;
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
      if (streaming()) {
        mark = stream.lines.length;
        return;
      }
      previousPhrase = await currentVoiceOverPhrase();
      phrases = [];
      equalSamplesBeforeChange = 0;
    },
    async spokenPhraseLog() {
      if (streaming()) return phrasesSince(stream.lines, mark);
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
      return streaming() ? { mode: "streamed last phrase, every 40 ms" } : { mode: "last-phrase sampling", unchangedSamplesBeforeFirstChange: equalSamplesBeforeChange };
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
