import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { phrasesSince, startPhraseStream } from "../src/screen-readers.mjs";

function fakeOsascript() {
  const child = new EventEmitter();
  child.stderr = new PassThrough();
  child.kill = () => child.emit("exit", 0);
  return child;
}

test("phrasesSince keeps the phrases after the mark, without empty phrases or repeats next to each other", () => {
  const lines = ["Old phrase", "Entering Transactions table", "", "01-Jan-16 table", "01-Jan-16 table", "Done"];
  assert.deepEqual(phrasesSince(lines, 1), ["Entering Transactions table", "01-Jan-16 table", "Done"]);
  assert.deepEqual(phrasesSince(lines, lines.length), []);
});

test("startPhraseStream collects each phrase line, also one split across chunks", async () => {
  const child = fakeOsascript();
  const pending = startPhraseStream({ run: () => child, waitMs: 1000 });
  child.stderr.write("READY\nPHRASE:Entering Trans");
  child.stderr.write("actions table\nPHRASE:01-Jan-16\n");
  const stream = await pending;
  await new Promise((done) => setImmediate(done));
  assert.ok(stream);
  assert.deepEqual(stream.lines, ["Entering Transactions table", "01-Jan-16"]);
  stream.stop();
  assert.equal(stream.alive, false);
});

test("startPhraseStream gives up when osascript never answers, so sampling takes over", async () => {
  const child = fakeOsascript();
  let killed = false;
  child.kill = () => { killed = true; child.emit("exit", 0); };
  assert.equal(await startPhraseStream({ run: () => child, waitMs: 200 }), null);
  assert.equal(killed, true);
});
