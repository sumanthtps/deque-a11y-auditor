// Loads settings from a .env file in the folder you run a command from (BASE_URL, HR_INTERVIEWER_EMAIL,
// A11Y_TEST_SITE and so on), so they need not be exported in every shell. A value already set in the shell
// wins over the file. Set A11Y_ENV_FILE to use another file. The file stays on your computer: .env is in
// .gitignore, and nothing here prints or saves its values.
//
// Only a command started from src/ (npm run ..., npx deque-a11y-auditor ...) reads the file. Tests and
// other code that import these modules do not.
import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  process.loadEnvFile(path);
  return path;
}

// The file this command read its settings from, or null.
export const envFile = loadDotEnv();
