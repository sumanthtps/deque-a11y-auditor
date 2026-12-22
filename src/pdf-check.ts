// Linked PDFs, checked against PDF/UA with the free veraPDF command line tool when it is installed
// (https://verapdf.org, or set A11Y_VERAPDF to its path). Without it, the check is skipped and the
// report says so. Only same-site PDF links are fetched, with GET, a few at a time.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Page } from "playwright";

const run = promisify(execFile);

function verapdfCommand(env = process.env) {
  const command = env.A11Y_VERAPDF || "verapdf";
  if (/[&|<>^%"'`;$()\r\n]/.test(command)) throw new Error("A11Y_VERAPDF must be a plain path to the veraPDF command.");
  return { command };
}

const MAX_BYTES = 30 * 1024 * 1024;

// On Windows veraPDF is a .bat file, which needs cmd.exe. Node's shell option joins arguments without
// quotes, so a path with a space breaks; here every part is quoted. The command check above rules out
// quotes and shell characters, and Windows paths cannot contain a double quote.
export function commandLine(command: string, args: string[], platform = process.platform, env = process.env) {
  if (platform !== "win32") return { file: command, args, options: {} };
  return { file: env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${[command, ...args].map((part) => `"${part}"`).join(" ")}"`], options: { windowsVerbatimArguments: true } };
}

const runVerapdf = (command: string, args: string[], options) => {
  const line = commandLine(command, args);
  return run(line.file, line.args, { ...options, ...line.options });
};

export async function verapdfAvailable(env = process.env) {
  try {
    const { command } = verapdfCommand(env);
    await runVerapdf(command, ["--version"], { timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

// veraPDF's JSON report changed shape between versions, so the result is found wherever it sits.
export function readVerapdf(json) {
  const report = typeof json === "string" ? JSON.parse(json) : json;
  let compliant = null;
  let failedRules = 0;
  const clauses = [];
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== "object") return;
    if (typeof value.compliant === "boolean") compliant = compliant === null ? value.compliant : compliant && value.compliant;
    if (typeof value.failedRules === "number") failedRules += value.failedRules;
    if (value.status === "FAILED" && (value.clause || value.specification)) clauses.push(`${value.clause ?? ""} ${value.description ?? ""}`.trim());
    for (const entry of Object.values(value)) walk(entry);
  };
  walk(report);
  return { compliant, failedRules, clauses: [...new Set(clauses)].slice(0, 8) };
}

export async function pdfLinks(page: Page, limit = 3) {
  return page.evaluate((most) => [...document.querySelectorAll<HTMLElement>("a[href]")]
    .filter((link) => link.checkVisibility() && /\.pdf(?:$|[?#])/i.test(link.getAttribute("href")) && new URL(link.href).origin === location.origin)
    .slice(0, most).map((link) => ({ href: link.href, text: (link.innerText || link.getAttribute("aria-label") || "").trim().slice(0, 80), target: `a[href="${CSS.escape(link.getAttribute("href"))}"]` })), limit);
}

// Returns findings in the shape the scan records, and a note for the coverage line.
export async function checkPdfs(page: Page, { env = process.env, limit = 3 } = {}) {
  const links = await pdfLinks(page, limit);
  if (!links.length) return { findings: [], note: "" };
  if (!await verapdfAvailable(env)) return { findings: [], note: ` ${links.length} linked PDF${links.length === 1 ? " was" : "s were"} not checked: veraPDF is not installed.` };
  const folder = await mkdtemp(join(tmpdir(), "a11y-pdf-"));
  const findings = [];
  let checked = 0;
  try {
    const { command } = verapdfCommand(env);
    for (const [index, link] of links.entries()) {
      // Each file on its own: one that fails to download does not lose what earlier files found.
      let result;
      try {
        // Same site only, so no redirects, and the size is known before the body is read.
        const head = await page.request.head(link.href, { timeout: 20_000, maxRedirects: 0 });
        const size = Number(head.headers()["content-length"]);
        if (head.status() !== 200 || !(size > 0 && size <= MAX_BYTES)) continue;
        const response = await page.request.get(link.href, { timeout: 20_000, maxRedirects: 0 });
        if (response.status() !== 200) continue;
        const body = await response.body();
        if (body.subarray(0, 5).toString() !== "%PDF-" || body.length > MAX_BYTES) continue;
        const file = join(folder, `${index + 1}.pdf`);
        await writeFile(file, body);
        // veraPDF exits with a non-zero code when the file does not comply, and still prints the report.
        const output = await runVerapdf(command, ["--format", "json", "--flavour", "ua1", file], { timeout: 120_000, maxBuffer: 32 * 1024 * 1024 })
          .then(({ stdout }) => stdout, (error) => error.stdout ?? "");
        result = readVerapdf(output);
      } catch {
        continue;
      }
      checked++;
      if (result.compliant === false) {
        findings.push({
          rule: "pdf-not-accessible", targets: link.target ? [link.target] : ["body"], count: 1,
          summary: `The linked PDF "${link.text || link.href.split("/").pop()}" fails ${result.failedRules || "some"} PDF/UA rules${result.clauses.length ? `, such as ${result.clauses.slice(0, 3).join("; ")}` : ""}.`,
        });
      }
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  const skipped = links.length - checked;
  return { findings, note: ` veraPDF checked ${checked} of ${links.length} linked PDF${links.length === 1 ? "" : "s"}${skipped ? `; ${skipped} could not be downloaded or read` : ""}.` };
}
