// Loads settings from a .env file in the folder you run a command from (BASE_URL, HR_INTERVIEWER_EMAIL,
// A11Y_TEST_SITE and so on), so they need not be exported in every shell. A value already set in the shell
// wins over the file. Set A11Y_ENV_FILE to use another file. The file stays on your computer: .env is in
// .gitignore, and nothing here prints or saves its values.
//
// Only a command started from src/ (npm run ..., npx deque-a11y-auditor ...) reads the file. Tests and
// other code that import these modules do not.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));

export function loadDotEnv({ env = process.env, file = env.A11Y_ENV_FILE || ".env", entry = process.argv[1] }: { env?: NodeJS.ProcessEnv; file?: string; entry?: string } = {}) {
  let started: string | undefined;
  try {
    started = entry && dirname(realpathSync(entry));
  } catch {
    return null;
  }
  if (started !== here) return null;
  const path = resolve(file);
  if (!existsSync(path)) {
    if (env.A11Y_ENV_FILE) throw new Error(`A11Y_ENV_FILE names ${path}, which does not exist.`);
    return null;
  }
  if (env !== process.env) throw new Error("loadDotEnv only loads into process.env.");
  const text = readFileSync(path, "utf8");
  // Names only, never values: what the file sets, what the shell already set (and so wins), and where an
  // unquoted # cut a value short, as Node reads everything after it as a comment.
  const keys = Object.keys(parseEnv(text));
  const shell = keys.filter((name) => Object.hasOwn(process.env, name));
  const cut = [...text.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^"'`\s][^\n]*)$/gm)].filter(([, , value]) => /(?:^|\S)#/.test(value)).map(([, name]) => name);
  process.loadEnvFile(path);
  report = { file: path, keys, shell, cut };
  return path;
}

export interface EnvReport { file: string; keys: string[]; shell: string[]; cut: string[] }
let report: EnvReport | null = null;

// What the .env file held, for a command to show at its start, or null.
export const envReport = () => report;

// Lines that say which file was read and what to check, with names and never values.
export function envLines(found: EnvReport | null = report, { want = [] as string[] } = {}) {
  if (!found) return [`No .env file in ${process.cwd()}: settings come from the shell only. The start command (npm start) makes one and asks for the site, or copy .env.example to .env.`];
  const lines = [`Settings from ${found.file}: ${found.keys.length ? found.keys.join(", ") : "none"}.`];
  if (found.shell.length) lines.push(`Your shell also sets ${found.shell.join(", ")}, and the shell wins over .env. Run "unset ${found.shell.join(" ")}" to use the file's values.`);
  if (found.cut.length) lines.push(`${found.cut.join(", ")} ${found.cut.length === 1 ? "has" : "have"} a # with no quotes around the value, so everything from the # on was dropped. Put the value in double quotes, like NAME="value#with#hash".`);
  const missing = want.filter((name) => !process.env[name]);
  if (missing.length) lines.push(`Not set: ${missing.join(", ")}.`);
  return lines;
}

// The file this command read its settings from, or null.
export const envFile = loadDotEnv();
