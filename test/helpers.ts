// Shared helpers for the tests. Fixtures hold only the fields a test needs, so these read them as the full
// types the code takes.
import { EventEmitter } from "node:events";
import type { ChildProcess, SpawnOptions, spawn } from "node:child_process";
import type { Check, Run } from "../src/types.ts";

export const asRun = (value: unknown) => value as Run;
export const asRuns = (value: unknown) => value as Run[];
export const asCheck = (value: unknown) => value as Check;

// A child process that a test drives itself: it records the signals it was sent and exits when told to.
export type FakeChild = ChildProcess & { signals: NodeJS.Signals[] };

export function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  Object.assign(child, { exitCode: null, signalCode: null, pid: undefined, signals: [] });
  child.kill = (signal?: number | NodeJS.Signals) => {
    child.signals.push((signal ?? "SIGTERM") as NodeJS.Signals);
    return true;
  };
  return child;
}

// A stand-in for child_process.spawn that returns a fake child.
export type SpawnCall = { command: string; args: readonly string[]; options: SpawnOptions };
export const fakeSpawn = (make: (call: SpawnCall) => ChildProcess) =>
  ((command: string, args: readonly string[] = [], options: SpawnOptions = {}) => make({ command, args, options })) as unknown as typeof spawn;

// The text of an MCP tool's answer.
export const textOf = (result: unknown) => (result as { content: { type: string; text: string }[] }).content[0].text;

// The port a test server listens on.
export const portOf = (server: { address(): unknown }) => (server.address() as import("node:net").AddressInfo).port;

// A whole answer from a fake AI model, with the usage fields the SDK expects, for MockLanguageModelV3's doGenerate.
type Generated = Extract<NonNullable<ConstructorParameters<typeof import("ai/test").MockLanguageModelV3>[0]>["doGenerate"], (...args: never[]) => unknown>;
export type GeneratedResult = Awaited<ReturnType<Generated>>;
export const generated = (text: string, tokens = 10): GeneratedResult => ({
  content: [{ type: "text", text }],
  finishReason: { unified: "stop", raw: undefined },
  usage: {
    inputTokens: { total: tokens, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: tokens, text: undefined, reasoning: undefined },
  },
  warnings: [],
});
