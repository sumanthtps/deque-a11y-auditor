// Every verdict says why, and a waiver file lets a team accept a known finding for a while. A waived
// finding stays in the report, marked with its reason, owner, and end date; once the date passes it
// counts again. Waivers live in a11y-waivers.json (or --waivers), in the repository, so they are reviewed.
//
//   { "waivers": [ { "rule": "color-contrast", "selector": "#legacy-banner", "page": "https://example.com/careers*",
//                    "reason": "Banner is replaced in the March release", "owner": "web team", "expires": "2027-03-31" } ] }
import { readFile } from "node:fs/promises";
import { checkpoints } from "./checkpoints.ts";

export interface Waiver {
  rule: string;
  reason: string;
  selector?: string;
  page?: string;
  owner?: string;
  expires: string;
}
import type { Check, Run } from "./types.ts";
import { codeOf, messageOf } from "./files.ts";

const byId = new Map(Object.values(checkpoints).map((checkpoint) => [checkpoint.id, checkpoint]));
const heard = (check: Check) => check.announcements?.filter(Boolean).slice(0, 2).map((phrase: string) => `"${phrase}"`).join(" and ");

// One sentence on why a check got its result, for checks that do not already say.
export function explain(check: Check) {
  if (check.reason) return check.reason;
  if (check.rule && check.summary) return check.summary.split("\n")[0];
  const name = byId.get(check.id)?.title ?? check.id;
  if (check.result === "pass") {
    if (check.id === checkpoints.focus.id) return `Focus reached ${check.expected} and stayed there.`;
    if (check.id === checkpoints.control.id) return `The browser exposed the expected name, role, and state, and the screen reader said ${heard(check) || "it"}.`;
    if (check.id === checkpoints.status.id) return `The message appeared without moving focus, and the screen reader said ${heard(check) || "it"}.`;
    return `${name}: the expected result was observed.`;
  }
  if (check.result === "fail") return `${name}: expected ${typeof check.expected === "string" ? check.expected : "the result in the test"}, but it was not observed.`;
  return `${name}: ${check.result.replaceAll("-", " ")}.`;
}

export function addReasons(checks: Check[]) {
  for (const check of checks) check.reason ??= explain(check);
  return checks;
}

const globToRegExp = (glob: string) => new RegExp(`^${glob.split("*").map((part: string) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

export const validDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

export async function loadWaivers(file: string | undefined): Promise<Waiver[]> {
  if (!file) return [];
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    const waivers: Partial<Waiver>[] = Array.isArray(parsed.waivers) ? parsed.waivers : [];
    // A waiver without a real end date would last forever, so it is an error, not a silent pass.
    const undated = waivers.filter((waiver) => !validDate(waiver.expires));
    if (undated.length) throw new Error(`Every waiver needs an end date as YYYY-MM-DD; ${undated.map((waiver) => waiver.rule ?? "a waiver").join(", ")} has none or an invalid one.`);
    return waivers.filter((waiver): waiver is Waiver => Boolean(waiver.rule && waiver.reason));
  } catch (error) {
    if (codeOf(error) === "ENOENT") return [];
    throw new Error(`Could not read the waivers in ${file}: ${messageOf(error)}`);
  }
}

// Marks matching failures and advisories as waived until the waiver expires. Checks that were never
// decided (needs review, inconclusive) cannot be waived, because a waived check counts toward a pass.
// Returns the waivers that have expired.
export function applyWaivers(run: Run, waivers: Waiver[], today = new Date()) {
  const expired: Waiver[] = [];
  for (const waiver of waivers) {
    // A waiver that slipped past loadWaivers without a valid date counts as ended.
    const ended = !validDate(waiver.expires) || new Date(`${waiver.expires}T23:59:59Z`) < today;
    if (waiver.page && !globToRegExp(waiver.page).test(run.target ?? "")) continue;
    for (const check of run.checks ?? []) {
      if (check.id !== waiver.rule || !["fail", "advisory"].includes(check.result)) continue;
      if (waiver.selector && !String(check.selector ?? "").includes(waiver.selector)) continue;
      if (ended) {
        check.expiredWaiver = { reason: waiver.reason, expires: waiver.expires };
        if (!expired.includes(waiver)) expired.push(waiver);
        continue;
      }
      check.waived = { reason: waiver.reason, owner: waiver.owner ?? null, expires: waiver.expires ?? null, was: check.result };
      check.result = "waived";
    }
  }
  return expired;
}
