// The parts of the issue report about the run itself, not one issue: what the screen reader said (the reading
// order map, every item and Tab stop with its whole statement), the video of the whole run as one playlist, and the
// screenshots taken along the way. Pictures and videos stay as files beside the report, so it stays small.
import { icon, zoomable } from "./report-ui.ts";
import { shortClock, webVtt } from "./video.ts";
import type { Run, RunEntry, VideoClip } from "./types.ts";

const htmlEntities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => htmlEntities[char]);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const hidden = (value: unknown) => value == null || value === "" || value === "Restricted evidence";

// A path from the report's folder to a file beside it. A path that leaves the folder or names a scheme is refused.
export const nearFile = (path: unknown) => {
  const value = String(path ?? "");
  return value && !/^[a-z][a-z0-9+.-]*:/i.test(value) && !value.startsWith("/") && !value.split("/").includes("..") ? value : "";
};

// The name a reader goes by in the report.
export const readerName = (run: Run) => (run.screenReader === "nvda" ? "NVDA" : run.screenReader === "voiceover" ? "VoiceOver" : "The screen reader");

// Each page the run tested, with the screen reader's read-through of it when there was one. A read-through names the
// page it read (run.page); a page scan does not.
export interface PageRuns {
  number: number;
  name: string;
  scan: RunEntry;
  spoken: RunEntry | null;
}

export function pagesOf(entries: RunEntry[]): PageRuns[] {
  const scans = entries.filter(({ run }) => !run.page);
  return scans.map((scan, index) => ({ number: index + 1, name: scan.run.case ?? `Page ${index + 1}`, scan, spoken: entries.find(({ run }) => run.page && run.page === scan.run.case) ?? null }));
}

// What the screen reader said at an element, found by the element's selector: at its Tab stop, or after it was pressed.
export function speechBySelector(entries: RunEntry[]) {
  const said = new Map<string, { reader: string; when: string; speech: string }[]>();
  const add = (target: unknown, entry: { reader: string; when: string; speech: string }) => {
    if (hidden(target) || hidden(entry.speech)) return;
    const list = said.get(String(target)) ?? [];
    if (!list.some((item) => item.speech === entry.speech && item.when === entry.when)) list.push(entry);
    said.set(String(target), list);
  };
  for (const { run } of entries) {
    const reader = readerName(run);
    for (const stop of run.tabHeard ?? []) add(stop.target, { reader, when: "at its Tab stop", speech: stop.speech });
    for (const press of run.pressHeard ?? []) add(press.target, { reader, when: "after it was pressed", speech: press.speech });
  }
  return said;
}

const placedWords = (run: Run) => (run.readingMap?.placedBy === "words"
  ? `${readerName(run)} gives no positions, so each item was put on the page by matching its words; an item whose words match nothing on the page could not be placed.`
  : `${readerName(run)} gave the place of each item on the screen; an item it gave no place for could not be numbered on the picture.`);

const component = (role: unknown, name: unknown, target: unknown) => {
  const words = [hidden(role) ? "" : String(role), hidden(name) ? "with no name" : `"${String(name)}"`].filter(Boolean).join(", ");
  return `${escape(words)}${hidden(target) ? "" : `<br><code class="quiet small">${escape(target)}</code>`}`;
};

// What a read-through heard: the numbered reading map, every item, every Tab stop and every press, each whole.
export function readerEvidence(spoken: Run, { id, title }: { id: string; title: string }) {
  const parts: string[] = [];
  const reader = readerName(spoken);
  const heard = (spoken.heard ?? []).filter((item) => !hidden(item.text));
  const map = spoken.readingMap;
  const image = map && nearFile(map.image);
  const unplaced = heard.filter((item) => item.placed === false).length;
  if (heard.length) {
    parts.push(`<h4 id="${id}-order">${icon("map")} The order ${escape(reader)} read the page</h4>`);
    // A player for the read-through: one item at a time, with its place framed on the map, its row marked, and its
    // words read aloud by the browser's own voice when wanted, like playing back the screen reader.
    const steps = heard.map((item, index) => ({ n: item.number ?? index + 1, text: item.text, box: item.box ?? null, jump: item.jump }));
    parts.push(`<div class="stepper" data-steps="${id}" role="group" aria-label="Step through what ${escape(reader)} said">
      <div class="stepper-buttons"><button type="button" class="step-prev">${icon("chevronLeft")}Previous</button><button type="button" class="step-play" aria-pressed="false">${icon("play")}<span>Play</span></button><button type="button" class="step-next">Next${icon("chevronRight")}</button>
      <label class="step-voice small"><input type="checkbox" class="step-speak"> Read aloud with this browser's voice</label>
      <button type="button" class="step-download">${icon("download")}Download what ${escape(reader)} said (text)</button></div>
      <p class="step-now"><span class="step-count">Item 0 of ${heard.length}</span> <span class="step-text">Choose Next or Play to go through the items in the order ${escape(reader)} read them.</span></p>
      <script type="application/json" class="step-data">${JSON.stringify({ title, reader, steps }).replaceAll("<", "\\u003c")}</script></div>`);
    if (image) {
      parts.push(`<figure class="reading-map" data-map="${id}">${zoomable(`<img src="${escape(image)}" alt="The page with each item ${escape(reader)} read framed and numbered in reading order" data-width="${map!.width}"><span class="map-focus" hidden></span>`, `The order ${reader} read ${title}`, "wide")}
        <figcaption>${map!.placed} of ${map!.total} items are numbered in the order ${escape(reader)} read them. A red number was read after an item shown below or after it on the page. ${escape(placedWords(spoken))}${unplaced ? ` ${plural(unplaced, "item")} could not be placed; the list marks them.` : ""}</figcaption></figure>`);
    }
    parts.push(`<details class="said-list" open><summary>${icon("speaker")}Every item, with all ${escape(reader)} said (${heard.length})</summary><div class="scroll-table" tabindex="0" role="region" aria-label="What ${escape(reader)} said for each item, in reading order"><table><caption class="sr-only">What ${escape(reader)} said for each item, in reading order</caption><thead><tr><th scope="col">#</th><th scope="col">What ${escape(reader)} said</th><th scope="col">On the picture</th></tr></thead>
      <tbody data-rows="${id}">${heard.map((item, index) => `<tr${item.jump ? ' class="jump"' : ""} data-n="${item.number ?? index + 1}"><td><button type="button" class="step-go" data-n="${item.number ?? index + 1}" aria-label="Show item ${item.number ?? index + 1}">${item.number ?? index + 1}</button></td><td class="statement">${escape(item.text)}</td><td>${item.placed === false ? '<span class="badge needs-review">Not placed</span>' : item.jump ? '<span class="badge fail">Read out of order</span>' : image ? "Numbered" : "—"}</td></tr>`).join("")}</tbody></table></div></details>`);
  }
  const stops = (spoken.tabHeard ?? []).filter((stop) => !hidden(stop.speech) || stop.repeatOf);
  if (stops.length) {
    parts.push(`<details class="said-list" open><summary>${icon("keyboard")}What ${escape(reader)} said at each Tab stop (${stops.length})</summary><div class="scroll-table" tabindex="0" role="region" aria-label="What ${escape(reader)} said at each Tab stop"><table><caption class="sr-only">What ${escape(reader)} said at each Tab stop</caption><thead><tr><th scope="col">#</th><th scope="col">Component</th><th scope="col">What ${escape(reader)} said</th></tr></thead>
      <tbody>${stops.map((stop, index) => `<tr><td>${index + 1}</td><td>${component(stop.role, stop.name, stop.target)}</td><td class="statement">${stop.repeatOf ? `<span class="quiet">Not listened to: a copy of ${escape(stop.repeatOf)} (listening once per repeat is on)</span>` : escape(stop.speech)}${stop.retried ? ' <span class="quiet small">(heard on the second try)</span>' : ""}</td></tr>`).join("")}</tbody></table></div></details>`);
  }
  const presses = (spoken.pressHeard ?? []).filter((press) => !hidden(press.target));
  if (presses.length) {
    const outcome: Record<string, string> = { pressed: "Pressed", "not-found": "Not found on the page" };
    parts.push(`<details class="said-list"><summary>${icon("toggle")}What ${escape(reader)} said after each press (${presses.length})</summary><div class="scroll-table" tabindex="0" role="region" aria-label="What ${escape(reader)} said after each press"><table><caption class="sr-only">What ${escape(reader)} said after each press</caption><thead><tr><th scope="col">Control</th><th scope="col">Result</th><th scope="col">What ${escape(reader)} said</th></tr></thead>
      <tbody>${presses.map((press) => `<tr><td>${escape(press.label ?? "")}<br><code class="quiet small">${escape(press.target)}</code></td><td>${escape(outcome[press.outcome] ?? press.outcome)}${press.verdict ? `<br><span class="quiet small">${escape(press.verdict === "silent" ? "Said nothing about the change" : press.verdict === "announced" ? "Announced the change" : press.verdict)}</span>` : ""}</td><td class="statement">${escape(press.speech) || '<span class="quiet">Nothing</span>'}</td></tr>`).join("")}</tbody></table></div></details>`);
  }
  return parts.join("");
}

function speechBlock(page: PageRuns) {
  const id = `speech-${page.number}`;
  const spoken = page.spoken?.run ?? null;
  if (!spoken) {
    // No reader ran: what the browser hands a screen reader at each Tab stop, from the keyboard pass.
    const stops = (page.scan.run.tabStops ?? []).filter((stop) => !hidden(stop));
    return `<section class="page-speech" id="${id}" aria-labelledby="${id}-title"><h3 id="${id}-title">${escape(page.name)}</h3><p class="quiet">No screen reader read this page. Below is what the browser gives a screen reader at each Tab stop: the name and role, not words a reader said. VoiceOver on a Mac or NVDA on Windows adds what it actually says.</p>
      ${stops.length ? `<details class="said-list" open><summary>${icon("keyboard")}Each Tab stop (${stops.length})</summary><div class="scroll-table" tabindex="0" role="region" aria-label="Each Tab stop of ${escape(page.name)}"><table><caption class="sr-only">Each Tab stop</caption><thead><tr><th scope="col">#</th><th scope="col">Name and role the browser gives a screen reader</th></tr></thead><tbody>${stops.map((stop, index) => `<tr><td>${index + 1}</td><td>${escape(stop)}</td></tr>`).join("")}</tbody></table></div></details>` : ""}</section>`;
  }
  const reader = readerName(spoken);
  const body = readerEvidence(spoken, { id, title: page.name }) || `<p class="quiet">${escape(reader)} said nothing that was kept for this page.${spoken.errors?.length ? ` ${escape(spoken.errors[0])}` : ""}</p>`;
  return `<section class="page-speech" id="${id}" aria-labelledby="${id}-title"><h3 id="${id}-title">${escape(page.name)} <span class="quiet small">read by ${escape(reader)}</span></h3>${body}</section>`;
}

export function speechSection(pages: PageRuns[]) {
  if (!pages.length) return "";
  const readers = [...new Set(pages.flatMap(({ spoken }) => (spoken ? [readerName(spoken.run)] : [])))];
  const intro = readers.length
    ? `Everything ${readers.join(" and ")} said, word for word: each item it read from the top of the page, numbered on a picture of the page, and what it said at each Tab stop and after each press.`
    : "No screen reader ran on this run, so this shows what the browser gives a screen reader. Run on a Mac (VoiceOver) or Windows (NVDA) to hear what a reader says.";
  return `<section id="speech" aria-labelledby="speech-title"><h2 id="speech-title" tabindex="-1">${icon("speaker")} What the screen reader said</h2><p class="section-note">${escape(intro)}</p>${pages.map(speechBlock).join("\n")}</section>`;
}

// Every video of the run in the order it happened: for each page the scan, the press window, the keyboard
// explorer and the screen reader's read-through. One player plays them one after another.
export interface VideoPart {
  page: string;
  label: string;
  file: string;
  captions: string;
  lengthMs: number;
  bytes: number;
  chapters: { start: number; text: string }[];
}

export function videoParts(pages: PageRuns[]) {
  const parts: VideoPart[] = [];
  const clip = (page: string, item: VideoClip) => {
    const file = nearFile(item.file);
    if (file) parts.push({ page, label: item.label, file, captions: "", lengthMs: item.lengthMs, bytes: item.bytes, chapters: item.chapters.map(({ start, text }) => ({ start, text })) });
  };
  for (const page of pages) {
    const { run } = page.scan;
    const file = nearFile(run.video?.file);
    if (run.video && file) parts.push({ page: page.name, label: "The page scan: loading, checks, the Tab walk", file, captions: run.video.captions?.length ? `data:text/vtt;base64,${Buffer.from(webVtt(run.video.captions)).toString("base64")}` : "", lengthMs: run.video.lengthMs, bytes: run.video.bytes, chapters: (run.video.byStep ? [] : run.video.chapters ?? []).map(({ start, text }) => ({ start, text })) });
    for (const item of (run.clips ?? []).filter((one) => one.kind !== "reader")) clip(page.name, item);
    for (const item of page.spoken?.run.clips ?? []) clip(page.name, item);
  }
  return parts;
}

export function videoSection(parts: VideoPart[], { off = false } = {}) {
  if (!parts.length) {
    return `<section id="video" aria-labelledby="video-title"><h2 id="video-title" tabindex="-1">${icon("video")} Video of the whole run</h2><p class="section-note">${off ? "Video was off for this run (A11Y_VIDEO=off). Set A11Y_VIDEO=all in .env to record every window of the run." : "No video was kept for this run. Private evidence (A11Y_EVIDENCE=private) records no video, and A11Y_VIDEO=failures keeps videos only for pages that failed."}</p></section>`;
  }
  const total = parts.reduce((sum, part) => sum + part.lengthMs, 0);
  const bytes = parts.reduce((sum, part) => sum + part.bytes, 0);
  const data = JSON.stringify(parts).replaceAll("<", "\\u003c");
  return `<section id="video" aria-labelledby="video-title"><h2 id="video-title" tabindex="-1">${icon("video")} Video of the whole run</h2>
  <p class="section-note">${plural(parts.length, "part")}, ${shortClock(total)} in all, ${(bytes / 1048576).toFixed(1)} MB. They play one after another: each page's scan, the window that pressed its controls, and the screen reader reading it. Choose a part or a chapter to jump to it. The videos are files beside this report: keep the folder together.</p>
  <div class="playlist">
    <div class="player"><video id="run-player" controls preload="metadata" src="${escape(parts[0].file)}" aria-describedby="run-now">${parts[0].captions ? `<track kind="captions" srclang="en" label="What was found and heard" default src="${escape(parts[0].captions)}">` : ""}<p>This browser cannot play the video. <a href="${escape(parts[0].file)}">Open the first part</a>.</p></video>
      <p id="run-now" class="now" aria-live="polite"></p>
      <div class="whole" aria-hidden="true"><div class="whole-bar"></div></div></div>
    <ol class="parts">${parts.map((part, index) => `<li><button type="button" class="part" data-part="${index}" aria-pressed="${index === 0}"><span class="part-num">${index + 1}</span><span><strong>${escape(part.page)}</strong><br><span class="small">${escape(part.label)}</span></span><span class="quiet small">${shortClock(part.lengthMs)}</span></button>
      ${part.chapters.length > 1 ? `<ul class="chapters">${part.chapters.map((chapter) => `<li><button type="button" class="chapter" data-part="${index}" data-at="${chapter.start}"><span class="quiet small">${shortClock(chapter.start)}</span> ${escape(chapter.text)}</button></li>`).join("")}</ul>` : ""}
      <a class="small" href="${escape(part.file)}" download>Download part ${index + 1}<span class="sr-only">, ${escape(part.page)}, ${escape(part.label)}</span></a></li>`).join("")}</ol>
  </div>
  <script id="run-parts" type="application/json">${data}</script></section>`;
}

// Steps through each read-through: Previous, Next and Play move one item at a time, frame it on the map, mark its
// row, and with "Read aloud" speak it with the browser's own voice. Download gives the words as a text file.
export const stepperScript = `
(() => {
  for (const box of document.querySelectorAll('.stepper')) {
    const id = box.dataset.steps;
    const data = JSON.parse(box.querySelector('.step-data').textContent);
    const steps = data.steps;
    const map = document.querySelector('[data-map="' + id + '"]');
    const image = map?.querySelector('img');
    const focus = map?.querySelector('.map-focus');
    const rows = document.querySelector('[data-rows="' + id + '"]');
    const count = box.querySelector('.step-count');
    const words = box.querySelector('.step-text');
    const play = box.querySelector('.step-play');
    const speak = box.querySelector('.step-speak');
    const voice = 'speechSynthesis' in window;
    if (!voice) speak.closest('label').hidden = true;
    let at = -1;
    let timer = null;
    function frame() {
      const step = steps[at];
      if (!focus || !image) return;
      if (!step || !step.box || !image.naturalWidth) { focus.hidden = true; return; }
      const scale = image.clientWidth / image.naturalWidth;
      Object.assign(focus.style, { left: (image.offsetLeft + step.box.left * scale - 3) + 'px', top: (image.offsetTop + step.box.top * scale - 3) + 'px', width: ((step.box.right - step.box.left) * scale + 6) + 'px', height: ((step.box.bottom - step.box.top) * scale + 6) + 'px' });
      focus.classList.toggle('jump', Boolean(step.jump));
      focus.hidden = false;
    }
    function show(index, { scroll = true } = {}) {
      at = Math.max(0, Math.min(steps.length - 1, index));
      const step = steps[at];
      count.textContent = 'Item ' + step.n + ' of ' + steps.length + (step.box ? '' : ' (not placed on the picture)') + ':';
      words.textContent = step.text;
      for (const row of rows?.querySelectorAll('tr') ?? []) row.classList.toggle('current', row.dataset.n === String(step.n));
      const row = rows?.querySelector('tr[data-n="' + step.n + '"]');
      if (row && scroll) row.scrollIntoView({ block: 'nearest' });
      frame();
    }
    function stop() {
      clearTimeout(timer);
      timer = null;
      if (voice) speechSynthesis.cancel();
      play.setAttribute('aria-pressed', 'false');
      play.querySelector('span').textContent = 'Play';
    }
    function next() {
      if (at + 1 >= steps.length) return stop();
      show(at + 1);
      if (speak.checked && voice) {
        const line = new SpeechSynthesisUtterance(steps[at].text);
        line.onend = () => { if (timer !== null) timer = setTimeout(next, 250); };
        timer = 0;
        speechSynthesis.speak(line);
      } else timer = setTimeout(next, 1800);
    }
    play.addEventListener('click', () => {
      if (play.getAttribute('aria-pressed') === 'true') return stop();
      play.setAttribute('aria-pressed', 'true');
      play.querySelector('span').textContent = 'Pause';
      if (at + 1 >= steps.length) at = -1;
      next();
    });
    box.querySelector('.step-next').addEventListener('click', () => { stop(); show(at + 1); });
    box.querySelector('.step-prev').addEventListener('click', () => { stop(); show(at - 1); });
    for (const button of rows?.querySelectorAll('.step-go') ?? []) button.addEventListener('click', () => { stop(); show(steps.findIndex((step) => String(step.n) === button.dataset.n), { scroll: false }); box.scrollIntoView({ block: 'nearest' }); });
    box.querySelector('.step-download').addEventListener('click', () => {
      const text = data.reader + ' read ' + data.title + ', in order:\\n\\n' + steps.map((step) => step.n + '. ' + step.text + (step.box ? '' : ' [not placed on the picture]') + (step.jump ? ' [read out of order]' : '')).join('\\n') + '\\n';
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      link.download = (data.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'page') + '-' + data.reader.toLowerCase() + '-transcript.txt';
      document.body.append(link);
      link.click();
      link.remove();
    });
    addEventListener('resize', frame);
    image?.addEventListener('load', frame);
  }
})();
`;

export const playlistScript = `
(() => {
  const video = document.querySelector('#run-player');
  const node = document.querySelector('#run-parts');
  if (!video || !node) return;
  const parts = JSON.parse(node.textContent);
  const total = parts.reduce((sum, part) => sum + part.lengthMs, 0);
  const before = (index) => parts.slice(0, index).reduce((sum, part) => sum + part.lengthMs, 0);
  const now = document.querySelector('#run-now');
  const bar = document.querySelector('.whole-bar');
  const clock = (ms) => { const s = Math.floor(Math.max(0, ms) / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  let current = 0;
  function show(index, at = 0, play = false) {
    current = index;
    const part = parts[index];
    if (!video.src.endsWith(part.file)) {
      video.src = part.file;
      for (const track of video.querySelectorAll('track')) track.remove();
      if (part.captions) { const track = document.createElement('track'); Object.assign(track, { kind: 'captions', srclang: 'en', label: 'What was found and heard', src: part.captions, default: true }); video.append(track); }
    }
    const seek = () => { video.currentTime = at / 1000; if (play) video.play().catch(() => {}); };
    if (video.readyState >= 1) seek(); else video.addEventListener('loadedmetadata', seek, { once: true });
    for (const button of document.querySelectorAll('.part')) button.setAttribute('aria-pressed', String(Number(button.dataset.part) === index));
    now.textContent = 'Part ' + (index + 1) + ' of ' + parts.length + ': ' + part.page + ', ' + part.label;
  }
  video.addEventListener('timeupdate', () => { bar.style.width = (100 * (before(current) + video.currentTime * 1000) / total) + '%'; });
  video.addEventListener('ended', () => { if (current + 1 < parts.length) show(current + 1, 0, true); });
  for (const button of document.querySelectorAll('.part')) button.addEventListener('click', () => show(Number(button.dataset.part), 0, true));
  for (const button of document.querySelectorAll('.chapter')) button.addEventListener('click', () => show(Number(button.dataset.part), Number(button.dataset.at), true));
  show(0);
})();
`;

// The pictures taken along the run, page by page: the page as it loaded, what each press opened, and the reading map.
export function screenshotSection(pages: PageRuns[], { off = false } = {}) {
  const groups = pages.map((page) => ({ page, shots: [...(page.scan.run.screenshots ?? []), ...(page.spoken?.run.screenshots ?? [])].filter((shot) => nearFile(shot.file)) })).filter(({ shots }) => shots.length);
  const count = groups.reduce((sum, { shots }) => sum + shots.length, 0);
  if (!count) {
    return `<section id="screenshots" aria-labelledby="screenshots-title"><h2 id="screenshots-title" tabindex="-1">${icon("image")} Screenshots of the run</h2><p class="section-note">${off ? "Screenshots of the run were off (A11Y_SCREENSHOTS=off). Each issue still has a picture of its element." : "No screenshots of the run were kept. Private evidence (A11Y_EVIDENCE=private) takes none, because a picture shows the page's content."}</p></section>`;
  }
  const kindWords: Record<string, string> = { page: "As loaded", opened: "After a press", reading: "Reading order" };
  return `<section id="screenshots" aria-labelledby="screenshots-title"><h2 id="screenshots-title" tabindex="-1">${icon("image")} Screenshots of the run</h2>
  <p class="section-note">${plural(count, "picture")}: each page as it loaded, what each press opened, and the order the screen reader read it. Select one to enlarge. Typed text and private fields are hidden.</p>
  ${groups.map(({ page, shots }) => `<h3 class="shots-page" id="shots-${page.number}">${escape(page.name)}</h3><ul class="gallery">${shots.map((shot) => `<li><figure>${zoomable(`<img loading="lazy" src="${escape(nearFile(shot.file))}" alt="${escape(shot.label)}">`, shot.label)}<figcaption><span class="badge ${shot.kind === "reading" ? "observed" : ""}">${escape(kindWords[shot.kind] ?? shot.kind)}</span> ${escape(shot.label.replace(`${page.name}: `, ""))}</figcaption></figure></li>`).join("")}</ul>`).join("")}</section>`;
}

export const runStyles = `
.section-note{color:var(--muted);margin:-.3rem 0 1rem;max-width:85ch}
.page-speech{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:1rem 1.2rem;box-shadow:var(--shadow);display:grid;gap:.8rem;scroll-margin-top:1rem}.page-speech+.page-speech{margin-top:1rem}
.page-speech h3{font-size:1.1rem}.page-speech h4{font-size:.98rem;display:flex;gap:.4rem;align-items:center}.page-speech h4 .icon{color:var(--accent)}
.reading-map{display:grid;gap:.4rem}.reading-map .zoom{position:relative}.map-focus{position:absolute;border:3px solid #ff7a00;border-radius:4px;box-shadow:0 0 0 3px rgba(255,122,0,.35);pointer-events:none;transition:all .15s}.map-focus.jump{border-color:var(--fail)}
.stepper{display:grid;gap:.5rem;background:var(--soft);border:1px solid var(--line);border-radius:10px;padding:.7rem .9rem;position:sticky;top:.5rem;z-index:2}.stepper-buttons{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}.step-voice{display:inline-flex;gap:.35rem;align-items:center;font-weight:600}.step-play[aria-pressed=true]{background:var(--accent);color:#fff;border-color:var(--accent)}
.step-now{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9rem;white-space:pre-wrap;margin:0}.step-count{font-family:system-ui,sans-serif;font-weight:700}
.step-go{min-width:2.2rem;padding:.1rem .4rem;font-size:.82rem}tr.current td{background:#fff3e0!important;box-shadow:inset 3px 0 0 #ff7a00}.zoom.wide img{max-height:34rem}
.scroll-table{max-height:30rem;overflow:auto;border:1px solid var(--line);border-radius:10px;margin-top:.4rem}.scroll-table table{margin:0}.scroll-table thead th{position:sticky;top:0;z-index:1}
.statement{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.86rem;white-space:pre-wrap}
tr.jump td{background:var(--fail-bg)}
.said{margin:0;background:var(--pass-bg);border:1px solid #a9dcb9;border-radius:10px;padding:.55rem .8rem;display:flex;gap:.6rem;align-items:flex-start}.said>.icon{color:var(--pass-ink);margin-top:.2rem}.said .label{color:var(--pass-ink)}.said q{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.88rem;white-space:pre-wrap}
.playlist{display:grid;grid-template-columns:minmax(0,1fr) minmax(16rem,22rem);gap:1rem;align-items:start}
.player{background:#0f1620;border-radius:12px;padding:.6rem;display:grid;gap:.5rem}.player video{width:100%;border-radius:8px;background:#000}.now{color:#e6ecf3;font-size:.9rem;margin:0 .2rem}
.whole{height:6px;background:#334;border-radius:3px;overflow:hidden;margin:0 .2rem .2rem}.whole-bar{height:100%;width:0;background:#5aa0ff}
.parts{list-style:none;padding:0;display:grid;gap:.5rem;max-height:34rem;overflow:auto}.parts>li{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:.5rem;display:grid;gap:.3rem}
.part{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:.6rem;align-items:start;text-align:left;width:100%;border:0;background:transparent;padding:.2rem}.part[aria-pressed=true]{background:var(--accent-bg);color:var(--info-ink)}
.part-num{display:inline-grid;place-items:center;width:1.6rem;height:1.6rem;border-radius:50%;background:var(--soft);font-weight:700;font-size:.8rem}
.chapters{list-style:none;padding:0 0 0 2.2rem;display:grid;gap:.1rem}.chapter{border:0;background:transparent;padding:.1rem .3rem;font-size:.84rem;text-align:left}
.gallery{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:.9rem}.gallery figure{display:grid;gap:.35rem}.gallery figcaption{font-size:.85rem}.gallery .zoom img{max-height:11rem;object-fit:cover;object-position:top}
.shots-page{font-size:1.02rem;margin:1rem 0 .5rem}
@media(max-width:60rem){.playlist{grid-template-columns:minmax(0,1fr)}}
@media print{.playlist video,.parts button.chapter{display:none}}
`;
