// The guides are only useful if their commands work. This test reads every command in the README and the
// docs, and checks that each npm script exists, each command line tool command exists, each option is one
// the script really accepts, and each A11Y_ setting is one the code reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { commands } from "../src/cli.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(join(root, file), "utf8");
const pkg = JSON.parse(read("package.json"));

// Hand-written guides; the KT session notes are lecture notes about manual testing, not about this tool.
function guides() {
  const files = ["README.md"];
  const walk = (folder: string) => {
    for (const name of readdirSync(join(root, folder))) {
      const path = join(folder, name);
      if (statSync(join(root, path)).isDirectory()) {
        if (!["a11y-kt-sessions", "sample-report", "slides"].includes(name)) walk(path);
      } else if (name.endsWith(".md")) {
        files.push(path);
      }
    }
  };
  walk("docs");
  return files;
}

// The options each script's parseArgs accepts, read from its source.
const optionCache = new Map();
export function optionsOf(script: string) {
  if (optionCache.has(script)) return optionCache.get(script);
  const source = read(join("src", script));
  const options = new Set();
  for (const [, name, type] of source.matchAll(/["']?([a-z][a-z0-9-]*)["']?\s*:\s*\{\s*type:\s*["'](string|boolean)["']/g)) {
    options.add(name);
    // With allowNegative, a boolean option can also be turned off with --no-<name>.
    if (type === "boolean" && /allowNegative:\s*true/.test(source)) options.add(`no-${name}`);
  }
  // audit.ts lists its options as arrays mapped to a type.
  for (const [, list] of source.matchAll(/\[\s*((?:["'][a-z0-9-]+["']\s*,?\s*)+)\]\.map\(\(key\) => \[key, \{ type/g)) {
    for (const [, name] of list.matchAll(/["']([a-z0-9-]+)["']/g)) options.add(name);
  }
  optionCache.set(script, options);
  return options;
}

const npmScripts = Object.fromEntries(Object.entries(pkg.scripts as Record<string, string>).map(([name, command]) => [name, command.match(/^node src\/([a-z-]+\.ts)$/)?.[1] ?? null]));

// Every command line in code: inside fences, and in inline code.
function commandLines(text: string) {
  const lines = [];
  for (const [, block] of text.matchAll(/```[a-z]*\n([\s\S]*?)```/g)) lines.push(...block.split("\n"));
  for (const [, inline] of text.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)) lines.push(inline);
  return lines.map((line) => line.replace(/\s+#.*$/, "").trim()).filter(Boolean);
}

export function parseCommand(line: string) {
  let match = line.match(/(?:^|\s)npm run cli\s+--\s+([a-z-]+)(?:\s+(.*))?$/);
  // npm run cli -- <command> is the command line tool run from the clone.
  if (match) return { kind: "cli", name: match[1], script: commands[match[1]] ? `${commands[match[1]].script}.ts` : null, args: match[2] ?? "" };
  match = line.match(/(?:^|\s)npm run ([a-z0-9:-]+)(?:\s+--\s+(.*))?$/);
  if (match) return { kind: "npm", name: match[1], script: npmScripts[match[1]], args: match[2] ?? "" };
  match = line.match(/(?:^|\s)node src\/([a-z-]+\.ts)(?:\s+(.*))?$/);
  if (match && match[1] !== "cli.ts") return { kind: "node", name: match[1], script: match[1], args: match[2] ?? "" };
  match = line.match(/(?:npx (?:--yes )?(?:--allow-git=all )?(?:github:sumanthtps\/)?deque-a11y-auditor|npx a11y-auditor|node src\/cli\.ts)\s+([a-z-]+)(?:\s+(.*))?$/);
  if (match) return { kind: "cli", name: match[1], script: commands[match[1]] ? `${commands[match[1]].script}.ts` : null, args: match[2] ?? "" };
  return null;
}

const flagsIn = (args: string) => [...args.matchAll(/(?:^|\s)--([a-z][a-z0-9-]*)/g)].map(([, flag]) => flag);

test("every npm script, CLI command, and option in the guides exists", () => {
  const problems = [];
  let checked = 0;
  for (const file of guides()) {
    for (const line of commandLines(read(file))) {
      const command = parseCommand(line);
      if (!command) continue;
      checked += 1;
      if (command.kind === "npm" && !Object.hasOwn(pkg.scripts, command.name)) {
        problems.push(`${file}: "npm run ${command.name}" is not a script in package.json`);
        continue;
      }
      if (command.kind === "cli" && !Object.hasOwn(commands, command.name) && !["doctor", "help", "version"].includes(command.name)) {
        problems.push(`${file}: "${command.name}" is not a command of the command line tool`);
        continue;
      }
      if (!command.script) continue;
      const accepted = optionsOf(command.script);
      for (const flag of flagsIn(command.args)) {
        if (!accepted.has(flag)) problems.push(`${file}: ${command.kind === "npm" ? `npm run ${command.name}` : command.name} does not accept --${flag} (in: ${line})`);
      }
    }
  }
  assert.ok(checked > 40, `only ${checked} commands were found in the guides`);
  assert.deepEqual(problems, []);
});

test("every A11Y_ setting the guides name is read by the code or the workflows", () => {
  const code = [
    ...readdirSync(join(root, "src")).map((name) => read(join("src", name))),
    ...readdirSync(join(root, ".github/workflows")).map((name) => read(join(".github/workflows", name))),
    read("action.yml"),
  ].join("\n");
  const problems = [];
  for (const file of guides()) {
    for (const [name] of read(file).matchAll(/\bA11Y_[A-Z0-9_]+\b/g)) {
      if (!code.includes(name)) problems.push(`${relative(root, join(root, file))}: ${name} is not read anywhere`);
    }
  }
  assert.deepEqual([...new Set(problems)], []);
});

test("the option reader finds the options of the scripts it checks", () => {
  assert.ok(optionsOf("audit.ts").has("case"));
  assert.ok(optionsOf("audit.ts").has("browser-only"));
  assert.ok(optionsOf("discover.ts").has("max-tabs"));
  assert.ok(optionsOf("suite.ts").has("shard"));
  assert.equal(optionsOf("discover.ts").has("no-such-option"), false);
  assert.ok(optionsOf("auto.ts").has("no-screen-reader"));
  assert.deepEqual(parseCommand("npm run audit -- --case x.json --browser-only"), { kind: "npm", name: "audit", script: "audit.ts", args: "--case x.json --browser-only" });
  assert.equal(parseCommand("npx --yes github:sumanthtps/deque-a11y-auditor discover --url https://example.com")!.script, "discover.ts");
  assert.equal(parseCommand("npx --yes --allow-git=all github:sumanthtps/deque-a11y-auditor discover --url https://example.com")!.script, "discover.ts");
});

// Flags of other tools that the guides mention on their own: npm, npx, Playwright, Guidepup, git, and veraPDF.
// Options of other tools the guides name: npx, npm, Playwright, git, guidepup, and Electron's own switches.
const otherTools = new Set(["yes", "allow-git", "package", "with-deps", "access", "ci", "name-only", "flavour", "native", "user-data-dir", "no-sandbox"]);

test("every option the guides mention on its own belongs to one of the scripts", () => {
  const known = new Set(readdirSync(join(root, "src")).filter((name) => name.endsWith(".ts")).flatMap((name) => [...optionsOf(name)]));
  const problems = [];
  for (const file of guides()) {
    for (const [, flag] of read(file).matchAll(/(?<![\w-])--([a-z][a-z0-9-]+)/g)) {
      if (!known.has(flag) && !otherTools.has(flag)) problems.push(`${file}: --${flag} is not an option of any script`);
    }
  }
  assert.deepEqual([...new Set(problems)], []);
});

test("every link between the guides points to a file that exists", () => {
  const problems = [];
  for (const file of guides()) {
    const folder = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".";
    for (const [, target] of read(file).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/i.test(target)) continue;
      try {
        statSync(join(root, folder, decodeURIComponent(target)));
      } catch {
        problems.push(`${file}: the link to ${target} goes nowhere`);
      }
    }
  }
  assert.deepEqual(problems, []);
});
