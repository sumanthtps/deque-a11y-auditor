// Splits audits across CI machines. Silent checks (axe, page rules, keyboard) can run on as many
// machines as wanted. Screen reader audits run one per machine, because two readers on one desktop
// would mix their speech; by default two macOS and two Windows machines share them.
//
//   MAC_SR_SHARDS      macOS machines for VoiceOver audits (default 2)
//   WINDOWS_SR_SHARDS  Windows machines for NVDA audits (default 2)
//   SILENT_SHARDS      machines for browser-only audits (default auto: one per case, at most 4)
//
// In GitHub Actions these come from workflow_dispatch inputs or repository variables.
//   node src/shard.ts matrix --cases 2   prints the matrix as JSON
import { parseArgs } from "node:util";

const clamp = (value: string | undefined, fallback: number, max: number) => {
  const number = Number.parseInt(value ?? "", 10);
  return Number.isInteger(number) && number > 0 ? Math.min(number, max) : fallback;
};

// "2/3" is the second of three shards: every third case starting at the second.
export function inShard<T>(items: T[], shard: string | null | undefined) {
  if (!shard) return items;
  const match = /^(\d+)\/(\d+)$/.exec(shard);
  if (!match || Number(match[1]) < 1 || Number(match[1]) > Number(match[2])) throw new Error("--shard must look like 1/2.");
  const [index, total] = [Number(match[1]) - 1, Number(match[2])];
  return items.filter((_, position: number) => position % total === index);
}

export function shardMatrix(env = process.env, { cases = 1 } = {}) {
  const mac = Math.min(clamp(env.MAC_SR_SHARDS, 2, 8), cases);
  const windows = Math.min(clamp(env.WINDOWS_SR_SHARDS, 2, 8), cases);
  const silent = (env.SILENT_SHARDS ?? "auto").toLowerCase() === "auto" ? Math.min(cases, 4) : Math.min(clamp(env.SILENT_SHARDS, 1, 16), cases);
  const list = (os: string, reader: string, total: number) => Array.from({ length: total }, (_, index) => ({ os, reader, shard: `${index + 1}/${total}` }));
  return {
    native: { include: [...list("macos-15", "voiceover", mac), ...list("windows-2025", "nvda", windows)] },
    silent: { include: list("ubuntu-latest", "browser-only", silent) },
  };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { cases: { type: "string", default: "1" } } });
  if (positionals[0] !== "matrix") throw new Error("Usage: node src/shard.ts matrix --cases N");
  const matrix = shardMatrix(process.env, { cases: Math.max(1, Number(values.cases)) });
  console.log(`native=${JSON.stringify(matrix.native)}`);
  console.log(`silent=${JSON.stringify(matrix.silent)}`);
}
