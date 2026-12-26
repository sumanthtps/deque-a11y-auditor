// Test-only: prints, for each site, what the run tested (pages, presses, what the AI explorer chose) and the issue
// list its report shows, one line each, so the two explorers can be compared by hand with the live pages.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
const clip = (value: unknown, size = 140) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, size);
for (const site of readdirSync(root).filter((name) => existsSync(join(root, name, "run.log")))) {
  const folder = join(root, site);
  const resultsFile = join(folder, "results.json");
  console.log(`\n######## ${site}`);
  if (!existsSync(resultsFile)) {
    console.log(`no results.json. Log end:\n${readFileSync(join(folder, "run.log"), "utf8").split("\n").slice(-15).join("\n")}`);
    continue;
  }
  const results = JSON.parse(readFileSync(resultsFile, "utf8"));
  console.log(`kind=${results.run.kind} result=${results.summary.result} pages=${results.pages.length} issues=${results.summary.issues} places=${results.summary.places} byResult=${JSON.stringify(results.summary.byResult)}`);
  for (const page of results.pages) console.log(`  page ${clip(page.name, 20)} ${clip(page.target, 90)} result=${page.result} errors=${clip(page.errors.join(" | "), 160)}`);
  const explorerFile = join(folder, "explorer.json");
  if (existsSync(explorerFile)) {
    const explorer = JSON.parse(readFileSync(explorerFile, "utf8"));
    console.log(`  explorer model=${explorer.model} seconds=${explorer.seconds} modelFailures=${explorer.modelFailures} aiStopped=${explorer.aiStopped} errors=${explorer.errors.length}`);
    for (const page of explorer.pages) console.log(`  explored ${page.number} ${clip(page.url, 80)} pressed=${page.pressed} byAi=${page.byAi} byPicks=${page.byPicks} typed=${page.typed} opened=${page.opened} refused=${page.refused} plans=${page.plans} planFailures=${page.planFailures} ${page.seconds}s ${page.error ? `error=${clip(page.error, 120)}` : ""} ${page.stoppedEarly ? `stopped=${clip(page.stoppedEarly, 80)}` : ""}`);
    for (const decision of explorer.decisions.slice(0, 40)) console.log(`  decided p${decision.page} [${decision.by}] ${clip(decision.state, 70)}: ${clip(decision.actions.join("; "), 300)}${decision.error ? ` ERROR ${clip(decision.error, 160)}` : ""}`);
    for (const line of explorer.errors.slice(0, 15)) console.log(`  error ${clip(line, 200)}`);
  } else {
    for (const note of results.notes ?? []) console.log(`  note ${clip(note, 300)}`);
  }
  for (const issue of results.issues) {
    const place = issue.places[0] ?? {};
    console.log(`[${issue.result}|${issue.severity ?? "-"}] ${issue.id} x${issue.count} by ${issue.foundBy.join("+")} | ${clip(issue.title, 90)} | ${clip(place.summary, 120)} | at ${clip(place.element ?? place.selector, 80)}${place.states?.length ? ` | state ${clip(place.states.join(","), 60)}` : ""}`);
  }
}
