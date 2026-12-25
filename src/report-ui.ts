// The look and the shared parts of every HTML report: one light theme, the filter sidebar (search, dropdowns and
// the list of issue types), screenshots that open full size, and the grouping of rules into kinds of problem.
// reporting.ts (the full evidence) and issue-report.ts (the issue list that auto writes first) both use it.

const htmlEntities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => htmlEntities[char]);

// The kinds of problem the sidebar groups issue types under, in the order it lists them.
export const categories = [
  "Heard by the screen reader",
  "Names and labels",
  "Roles and states",
  "Keyboard and focus",
  "Announcements and messages",
  "Images and media",
  "Structure and reading order",
  "Pages, links and language",
  "Colour and layout",
  "Other checks",
] as const;

// A rule's kind of problem: what VoiceOver or NVDA said first, then the rule's id (the auditor's own rules say what
// they check), then its checkpoint. The first pattern that matches wins.
const byRule: [string, RegExp][] = [
  ["Heard by the screen reader", /^heard-|not-heard|not-read|said-twice|read-without-name|reading-jump|tab-silent/],
  ["Names and labels", /role-in-name|autocomplete/],
  ["Keyboard and focus", /^kb-|focus|tabindex|scrollable|accesskey/],
  ["Roles and states", /role|state|expanded|pressed|checked|selected|^aria-|dialog|clickable|toggle|opened|popup|tabs-no-selection|link-as-button|required/],
  ["Announcements and messages", /message|status|live|announce|silent|alert|error|indicator|hint/],
  ["Images and media", /^image|img|svg|alt|chart|caption|video|audio|media|^object-|^area-|image-of-text|css-image/],
  ["Names and labels", /label|name|placeholder|vague|symbol|developer-text|voice-control/],
  ["Structure and reading order", /heading|landmark|region|list|table|reading|order|bypass|skip|semantic|nested|^th-|^td-|layout|visual-|options|direction|hidden-visible|css-text|strikethrough|abbreviation/],
  ["Pages, links and language", /lang|link|title|frame|pdf|^html-|document|paste|cognitive|moving/],
  ["Colour and layout", /color|contrast|target-size|viewport|text-spacing|reflow|zoom/],
];
const byCheckpoint: [string, RegExp][] = [
  ["Images and media", /^1\.1\.1|^1\.2|^1\.4\.5/],
  ["Roles and states", /^4\.1\.2/],
  ["Names and labels", /^2\.5\.3|^2\.4\.6\.b|^3\.3\.2|^1\.3\.5/],
  ["Keyboard and focus", /^2\.1|^2\.4\.3|^2\.4\.7|^2\.4\.11|^3\.2\.1/],
  ["Announcements and messages", /^4\.1\.3|^3\.3\.1|^2\.2/],
  ["Structure and reading order", /^1\.3|^2\.4\.1|^2\.4\.6/],
  ["Pages, links and language", /^2\.4\.2|^2\.4\.4|^3\.1/],
];

export function categoryOf({ id, checkpoint, foundBy }: { id?: string | null; checkpoint?: string | null; foundBy?: string | null }): string {
  const rule = String(id ?? "").toLowerCase();
  if (/voiceover|nvda/i.test(String(foundBy ?? ""))) return categories[0];
  return byRule.find(([, pattern]) => pattern.test(rule))?.[0] ?? byCheckpoint.find(([, pattern]) => pattern.test(String(checkpoint ?? "")))?.[0] ?? "Other checks";
}

// One entry of the sidebar's list of issue types.
export interface IssueType {
  kind: string;
  title: string;
  category: string;
  count: number;
  result?: string;
}

// The sidebar list: kinds of problem, each with the issue types under it. Buttons filter the report; only one
// kind or type is chosen at a time, and choosing it again shows everything.
export function issueTypeList(types: IssueType[], words: Record<string, string>) {
  if (!types.length) return "";
  const groups = categories.map((category) => [category, types.filter((type) => type.category === category)] as const).filter(([, items]) => items.length);
  // Open on a wide screen; on a narrow one the sidebar sits above the issues, so the list starts closed there.
  return `<details class="side-box types-box" open><summary><h2 id="types-title">${icon("tag")} Issue types</h2></summary>
    <p class="quiet small">Choose a type to show only those issues. Choose it again to show all.</p>
    <ul class="types" aria-labelledby="types-title">${groups.map(([category, items]) => `<li><button type="button" class="type-group" data-class="category:${escape(category)}" aria-pressed="false">${categoryIcon(category)}<span class="type-name">${escape(category)}</span> <span class="count">${items.reduce((sum, item) => sum + item.count, 0)}</span></button>
      <ul>${items.map((item) => `<li><button type="button" class="type" data-class="kind:${escape(item.kind)}" aria-pressed="false">${item.result ? `<span class="dot ${escape(item.result)}" aria-hidden="true"></span>` : ""}<span class="type-name">${escape(item.title)}${item.result ? `<span class="sr-only">, ${escape(words[item.result] ?? item.result)}</span>` : ""}</span> <span class="count">${item.count}</span></button></li>`).join("")}</ul></li>`).join("")}</ul></details>`;
}

// A search box for the sidebar.
export const searchField = (label: string) => `<div class="field"><label for="search">${icon("search")} ${escape(label)}</label><input id="search" type="search" autocomplete="off" placeholder="Rule, element or words"></div>`;

// A dropdown filter. options: [value, label]; the first option shows everything.
export function dropdown(key: string, label: string, options: [string, string][]) {
  if (options.length < 2) return "";
  return `<div class="field"><label for="filter-${escape(key)}">${escape(label)}</label><select id="filter-${escape(key)}" data-filter="${escape(key)}"><option value="">All</option>${options.map(([value, name]) => `<option value="${escape(value)}">${escape(name)}</option>`).join("")}</select></div>`;
}

// A screenshot that opens full size in a dialog. The image keeps its own description; the button adds what it does.
export function zoomable(image: string, caption: string, className = "") {
  if (!image) return "";
  return `<button type="button" class="zoom${className ? ` ${className}` : ""}" data-caption="${escape(caption)}">${image}<span class="zoom-hint" aria-hidden="true">${icon("expand")} Enlarge</span><span class="sr-only">, open full size</span></button>`;
}

// The dialog that shows a screenshot full size. Escape, the Close button, or a click outside the picture closes it.
export const viewerHtml = `<dialog id="viewer" aria-labelledby="viewer-title"><div class="viewer-head"><h2 id="viewer-title">Screenshot</h2><button type="button" id="viewer-close">Close</button></div><div class="viewer-body"><img id="viewer-image" alt=""></div></dialog>`;

export const viewerScript = `
const viewer = document.querySelector('#viewer');
if (viewer) {
  const viewerImage = viewer.querySelector('#viewer-image');
  let opener = null;
  for (const button of document.querySelectorAll('.zoom')) button.addEventListener('click', () => {
    const image = button.querySelector('img');
    if (!image) return;
    opener = button;
    viewerImage.src = image.src;
    viewerImage.alt = image.alt;
    viewer.querySelector('#viewer-title').textContent = button.dataset.caption || image.alt || 'Screenshot';
    viewer.showModal();
    viewer.querySelector('#viewer-close').focus();
  });
  viewer.querySelector('#viewer-close').addEventListener('click', () => viewer.close());
  viewer.addEventListener('click', (event) => { if (event.target === viewer) viewer.close(); });
  viewer.addEventListener('close', () => { viewerImage.removeAttribute('src'); opener?.focus(); });
}
`;

// Filters items by every dropdown, the chosen issue type and the search box, hides the boxes left empty, and says
// how many are shown. items: elements with data-result, data-severity, data-pages ("|" between), data-found,
// data-kind, data-category and data-run. boxes: containers to hide when none of their items is shown.
export const filterScript = (itemSelector: string, boxSelector: string, noun: string) => `
(() => {
  const items = [...document.querySelectorAll(${JSON.stringify(itemSelector)})];
  const selects = [...document.querySelectorAll('select[data-filter]')];
  const classes = [...document.querySelectorAll('[data-class]')];
  const bars = [...document.querySelectorAll('button[data-set]')];
  const search = document.querySelector('#search');
  const status = document.querySelector('#shown');
  const clear = document.querySelector('#clear-filters');
  let chosen = '';
  const has = (item, key, value) => {
    if (!value) return true;
    const own = item.dataset[key] || '';
    return key === 'pages' || key === 'found' ? own.split('|').includes(value) : own === value;
  };
  function apply() {
    const words = (search?.value || '').trim().toLowerCase();
    const [classKey, classValue] = chosen ? [chosen.slice(0, chosen.indexOf(':')), chosen.slice(chosen.indexOf(':') + 1)] : ['', ''];
    let shown = 0;
    for (const item of items) {
      const context = item.closest('.rule')?.querySelector('header')?.textContent || '';
      const match = selects.every((select) => has(item, select.dataset.filter, select.value))
        && (!classKey || (item.dataset[classKey] || '') === classValue)
        && (!words || (item.textContent + ' ' + context).toLowerCase().includes(words));
      item.hidden = !match;
      if (match) shown++;
    }
    const filtering = Boolean(chosen || words || selects.some((select) => select.value));
    for (const box of document.querySelectorAll(${JSON.stringify(boxSelector)})) {
      const inside = [...box.querySelectorAll(${JSON.stringify(itemSelector)})];
      if (!inside.length) continue;
      box.hidden = filtering && !inside.some((item) => !item.hidden);
      if (box.matches('details.more')) box.open = filtering && !box.hidden;
    }
    for (const link of document.querySelectorAll('.contents a[href^="#"]')) {
      const target = document.querySelector(link.hash);
      if (target) link.parentElement.hidden = target.hidden;
    }
    for (const button of classes) button.setAttribute('aria-pressed', String(button.dataset.class === chosen));
    for (const bar of bars) {
      const [key, value] = [bar.dataset.set.slice(0, bar.dataset.set.indexOf(':')), bar.dataset.set.slice(bar.dataset.set.indexOf(':') + 1)];
      const select = document.querySelector('select[data-filter="' + key + '"]');
      bar.setAttribute('aria-pressed', String(key === 'category' ? chosen === 'category:' + value : Boolean(select) && select.value === value));
    }
    if (clear) clear.disabled = !filtering;
    if (status) status.textContent = 'Showing ' + shown + ' of ' + items.length + ' ${noun}';
    const none = document.querySelector('#no-match');
    if (none) none.hidden = shown > 0;
  }
  for (const select of selects) select.addEventListener('change', apply);
  search?.addEventListener('input', apply);
  for (const button of classes) button.addEventListener('click', () => { chosen = chosen === button.dataset.class ? '' : button.dataset.class; apply(); });
  // A dashboard bar sets its dropdown, or the issue type for a kind of problem; pressing it again clears it.
  for (const bar of bars) bar.addEventListener('click', () => {
    const at = bar.dataset.set.indexOf(':');
    const [key, value] = [bar.dataset.set.slice(0, at), bar.dataset.set.slice(at + 1)];
    if (key === 'category') chosen = chosen === 'category:' + value ? '' : 'category:' + value;
    else {
      const select = document.querySelector('select[data-filter="' + key + '"]');
      if (select) select.value = select.value === value ? '' : value;
    }
    apply();
  });
  clear?.addEventListener('click', () => { chosen = ''; for (const select of selects) select.value = ''; if (search) search.value = ''; apply(); search?.focus(); });
  const typesBox = document.querySelector('.types-box');
  if (typesBox && window.matchMedia('(max-width: 64rem)').matches) typesBox.open = false;
  window.resetFilters = () => { chosen = ''; for (const select of selects) select.value = ''; if (search) search.value = ''; apply(); };
  apply();
})();
`;

// The light theme. Every text colour meets 4.5:1 on the surfaces it sits on; results are named in words, and the
// colours only repeat them.
export const themeCss = `
:root{color-scheme:light;--page:#f5f7fa;--panel:#fff;--ink:#1c2430;--muted:#535f6d;--line:#d6dde6;--line-strong:#b8c2ce;--accent:#0a5bb5;--accent-bg:#e6f0fc;--soft:#eef2f6;
--fail:#c8222e;--fail-bg:#fdecec;--fail-ink:#9b1520;--pass:#1a7f3c;--pass-bg:#e4f5ea;--pass-ink:#11602b;--warn:#b77900;--warn-bg:#fdf3d7;--warn-ink:#6e4800;
--info:#2867c8;--info-bg:#e6effc;--info-ink:#174a9a;--shadow:0 1px 2px rgba(20,30,45,.06),0 2px 8px rgba(20,30,45,.05)}
*{box-sizing:border-box}html{scroll-padding-top:1rem}body{margin:0;background:var(--page);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
h1,h2,h3,h4,h5,p,ul,ol,dl,figure{margin:0}a{color:var(--accent)}code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.84rem}code{overflow-wrap:anywhere}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}[hidden]{display:none!important}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip{position:absolute;left:1rem;top:-5rem;background:var(--panel);color:var(--accent);padding:.6rem 1rem;border:2px solid var(--accent);border-radius:6px;z-index:5}.skip:focus{top:1rem}
.quiet,.no-image,figcaption{color:var(--muted)}.small{font-size:.86rem}
.top{background:var(--panel);border-top:4px solid var(--accent);border-bottom:1px solid var(--line)}
.top-inner{max-width:96rem;margin:auto;padding:1.25rem clamp(1rem,3vw,2rem) 1.1rem;display:flex;flex-wrap:wrap;gap:1rem 2rem;align-items:flex-end;justify-content:space-between}
.eyebrow{font-size:.8rem;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--accent)}.top h1{font-size:1.6rem;line-height:1.25;margin-top:.15rem}
.top-note{max-width:96rem;margin:auto;padding:0 clamp(1rem,3vw,2rem) 1rem}
.meta{color:var(--muted);font-size:.92rem;margin-top:.3rem;overflow-wrap:anywhere}
.actions{display:flex;flex-wrap:wrap;gap:.5rem}
button,.actions a,.button{font:inherit;font-size:.9rem;color:var(--ink);background:var(--panel);border:1px solid var(--line-strong);border-radius:8px;padding:.45rem .85rem;cursor:pointer;text-decoration:none;line-height:1.3}
button:hover,.actions a:hover,.button:hover{border-color:var(--accent);background:var(--accent-bg)}button:disabled{cursor:default;color:var(--muted);background:var(--soft);border-color:var(--line)}
.actions .primary{background:var(--accent);border-color:var(--accent);color:#fff}.actions .primary:hover{background:#084a93}
.layout{display:grid;grid-template-columns:19rem minmax(0,1fr);gap:1.75rem;padding:1.5rem clamp(1rem,3vw,2rem) 4rem;max-width:96rem;margin:auto}
.side{position:sticky;top:1rem;align-self:start;max-height:calc(100vh - 2rem);overflow:auto;display:grid;gap:1rem;padding:3px}
.side-box{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:1rem;box-shadow:var(--shadow)}.side-box>h2,.types-box>summary h2{font-size:.95rem;margin-bottom:.6rem}.types-box>summary{color:var(--ink);width:100%}.types-box>summary h2{display:inline;font-size:.95rem}.types-box[open]>summary{margin-bottom:.4rem}
.field{display:grid;gap:.25rem;font-size:.88rem;font-weight:600;margin-top:.7rem}.field:first-of-type{margin-top:0}
.field input,.field select{font:inherit;font-weight:400;font-size:.92rem;color:var(--ink);background:var(--panel);border:1px solid var(--line-strong);border-radius:8px;padding:.42rem .6rem;width:100%}
.filter-foot{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:space-between;margin-top:.8rem}#shown{font-size:.86rem;color:var(--muted)}
.types,.types ul{list-style:none;padding:0;margin:0}.types>li+li{margin-top:.6rem}.types ul{margin-top:.2rem;display:grid;gap:.15rem}
.types button{display:flex;width:100%;align-items:flex-start;gap:.5rem;text-align:left;border:1px solid transparent;background:transparent;border-radius:8px;padding:.35rem .5rem;font-size:.88rem}
.types button:hover{background:var(--soft);border-color:var(--line)}.types button[aria-pressed=true]{background:var(--accent-bg);border-color:var(--accent);color:var(--info-ink);font-weight:650}
.type-group{font-weight:650}.type-name{flex:1;min-width:0;overflow-wrap:anywhere}.type{padding-left:.75rem!important}.count{margin-left:auto;color:var(--muted);font-variant-numeric:tabular-nums;font-weight:600}
.dot{flex:none;width:.6rem;height:.6rem;border-radius:50%;margin-top:.45rem;background:var(--line-strong)}.dot.fail{background:var(--fail)}.dot:is(.needs-review,.advisory){background:var(--warn)}.dot.pass{background:var(--pass)}
.contents{list-style:none;padding:0;font-size:.88rem}.contents a{display:flex;justify-content:space-between;gap:.5rem;padding:.3rem .5rem;border-radius:6px;text-decoration:none;color:var(--ink)}.contents a:hover{background:var(--soft);text-decoration:underline}
.contents+h3,.side-box h3{font-size:.86rem;margin:.8rem 0 .3rem;color:var(--muted)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(10.5rem,1fr));gap:.8rem;list-style:none;padding:0}
.stats li{background:var(--panel);border:1px solid var(--line);border-top:4px solid var(--line-strong);border-radius:12px;padding:.8rem 1rem;box-shadow:var(--shadow)}
.stats strong{display:block;font-size:2rem;line-height:1.1;font-variant-numeric:tabular-nums}.stats span{color:var(--muted);font-size:.92rem}
.stats .fail{border-top-color:var(--fail)}.stats .needs-review{border-top-color:var(--warn)}.stats .advisory{border-top-color:var(--info)}.stats .pass{border-top-color:var(--pass)}
.badge{display:inline-flex;align-items:center;gap:.3rem;font-size:.78rem;font-weight:700;border-radius:999px;padding:.08rem .55rem;margin-right:.25rem;background:var(--soft);color:var(--ink);border:1px solid var(--line);white-space:nowrap}
.badge:is(.fail,.runner-error){background:var(--fail-bg);color:var(--fail-ink);border-color:#f3b8bc}.badge.pass{background:var(--pass-bg);color:var(--pass-ink);border-color:#a9dcb9}
.badge:is(.needs-review,.advisory,.blocked,.inconclusive,.manual-required,.incomplete){background:var(--warn-bg);color:var(--warn-ink);border-color:#ecd18c}
.badge.waived{background:var(--soft);color:var(--muted);border:1px dashed var(--muted)}.badge:is(.observed,.scan-complete,.browser-only,.new){background:var(--info-bg);color:var(--info-ink);border-color:#b5cdf3}
.severity,.sev{font-size:.8rem;font-weight:700;color:var(--ink);text-transform:uppercase;letter-spacing:.03em}.severity:is(.Critical,.Serious),.sev:is(.Critical,.Serious){color:var(--fail-ink)}
.zoom{position:relative;display:block;padding:4px;border:1px solid var(--line);border-radius:10px;background:var(--panel);cursor:zoom-in;max-width:100%}
.zoom:hover{border-color:var(--accent);background:var(--panel)}.zoom img{display:block;max-width:100%;max-height:12rem;border-radius:6px;margin:auto}
.zoom-hint{position:absolute;right:.4rem;bottom:.4rem;font-size:.72rem;font-weight:650;background:rgba(28,36,48,.82);color:#fff;border-radius:6px;padding:.05rem .4rem;opacity:0;transition:opacity .15s}
.zoom:is(:hover,:focus-visible) .zoom-hint{opacity:1}
#viewer{border:0;border-radius:14px;padding:0;max-width:min(96vw,90rem);max-height:94vh;box-shadow:0 20px 60px rgba(0,0,0,.35);overflow:hidden}#viewer::backdrop{background:rgba(15,22,32,.7)}
.viewer-head{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:.7rem 1rem;border-bottom:1px solid var(--line);background:var(--panel)}.viewer-head h2{font-size:1rem;overflow-wrap:anywhere}
.viewer-body{overflow:auto;max-height:calc(94vh - 3.6rem);background:repeating-conic-gradient(#eef1f5 0 25%,#fff 0 50%) 0 0/20px 20px;padding:1rem;text-align:center}.viewer-body img{max-width:100%;min-width:min(100%,36rem);height:auto}
details>summary{cursor:pointer;color:var(--accent);font-weight:600;font-size:.92rem;width:fit-content;max-width:100%;padding:.15rem 0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f6f8fa;border:1px solid var(--line);border-radius:8px;padding:.7rem;margin:.4rem 0;max-height:24rem;overflow:auto}
table{width:100%;border-collapse:collapse;text-align:left;font-size:.9rem;background:var(--panel)}caption{text-align:left;font-weight:650;padding:.5rem 0}
th,td{border-bottom:1px solid var(--line);padding:.5rem .6rem;vertical-align:top;overflow-wrap:anywhere}thead th{background:var(--soft);font-size:.84rem;color:var(--ink)}tbody th{font-weight:500}
.speech{display:flex;gap:.6rem;align-items:flex-start;background:var(--info-bg);border:1px solid #b5cdf3;border-radius:10px;padding:.55rem .8rem}.speech .label{color:var(--info-ink)}
.speech q{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.88rem;quotes:"\\201C" "\\201D"}
.label{font-weight:650;margin-right:.3rem}
.icon{width:1.1em;height:1.1em;flex:none;vertical-align:-.18em;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.badge .icon{width:1em;height:1em}button .icon,.actions a .icon{margin-right:.35rem}.types .icon{margin-top:.2rem;color:var(--muted)}.types button[aria-pressed=true] .icon{color:var(--info-ink)}
.field label{display:flex;align-items:center;gap:.35rem}.side-box h2 .icon{color:var(--accent);margin-right:.2rem}.zoom-hint .icon{width:.9em;height:.9em;vertical-align:-.12em}
summary .icon{margin:0 .3rem 0 .1rem;color:var(--accent)}.stats .icon{width:1.4rem;height:1.4rem;float:right;color:var(--muted)}.stats .fail .icon{color:var(--fail)}.stats .needs-review .icon{color:var(--warn-ink)}.stats .advisory .icon{color:var(--info)}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important;animation:none!important}}
@media(max-width:64rem){.layout{grid-template-columns:minmax(0,1fr)}.side{position:static;max-height:none}}
@media print{.actions,.side,.skip,.zoom-hint,#viewer{display:none!important}.layout{display:block;padding:0}body{background:#fff}.top{border:0}details{display:block}}
`;

// Icons, drawn inline so the report stays one file with nothing to load. An icon never stands alone: it sits
// beside words that say the same thing, so it is hidden from screen readers.
const circle = '<circle cx="12" cy="12" r="9"/>';
const shapes: Record<string, string> = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  cross: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  question: `${circle}<path d="M9.3 9.2a2.8 2.8 0 0 1 5.4 1c0 1.9-2.7 2.2-2.7 4"/><path d="M12 17.2h.01"/>`,
  fail: `${circle}<path d="M9 9l6 6M15 9l-6 6"/>`,
  pass: `${circle}<path d="M8 12.3l2.8 2.8L16.2 9.5"/>`,
  review: '<path d="M12 3.5l9.5 16.5h-19z"/><path d="M12 10v4.2M12 17.2h.01"/>',
  info: `${circle}<path d="M12 11v5.2M12 7.8h.01"/>`,
  blocked: `${circle}<path d="M8 12h8"/>`,
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  download: '<path d="M12 3.5v11.5M7.5 10.5l4.5 4.5 4.5-4.5M4.5 20h15"/>',
  print: '<path d="M6.5 9V3.5h11V9M6.5 17.5h-2.5v-7.5h16v7.5h-2.5"/><path d="M8 14h8v6.5H8z"/>',
  file: '<path d="M13.5 3H6v18h12V7.5z"/><path d="M13.5 3v4.5H18M9 12.5h6M9 16h6"/>',
  table: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v15"/>',
  braces: '<path d="M8.5 4.5C6.5 4.5 6.5 6 6.5 8s-2 4-2 4 2 0 2 4 0 3.5 2 3.5M15.5 4.5c2 0 2 1.5 2 3.5s2 4 2 4-2 0-2 4 0 3.5-2 3.5"/>',
  filter: '<path d="M3.5 5h17l-6.5 7.5v5.5l-4 2v-7.5z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  tag: '<path d="M3.5 3.5h8l9 9-8 8-9-9z"/><path d="M8 8h.01"/>',
  list: '<path d="M9 6h11.5M9 12h11.5M9 18h11.5M4 6h.01M4 12h.01M4 18h.01"/>',
  wrench: '<path d="M14.5 6.2a4 4 0 0 0-5.3 5.3L3.5 17.2l3.3 3.3 5.7-5.7a4 4 0 0 0 5.3-5.3l-2.5 2.5-2.3-.6-.6-2.3z"/>',
  code: '<path d="M8.5 6.5L3 12l5.5 5.5M15.5 6.5L21 12l-5.5 5.5"/>',
  pin: '<path d="M12 21s-6.5-5.7-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.3 12 21 12 21z"/><circle cx="12" cy="10.5" r="2.3"/>',
  book: '<path d="M4 4.5h5.5A2.5 2.5 0 0 1 12 7v13a2 2 0 0 0-2-2H4zM20 4.5h-5.5A2.5 2.5 0 0 0 12 7v13a2 2 0 0 1 2-2h6z"/>',
  speaker: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9.5a3.5 3.5 0 0 1 0 5M18.5 6.5a7.5 7.5 0 0 1 0 11"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M7.5 14h9"/>',
  toggle: '<rect x="2.5" y="7" width="19" height="10" rx="5"/><circle cx="16.5" cy="12" r="2.6"/>',
  bell: '<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l2 2h-15z"/><path d="M10 21h4"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><circle cx="9" cy="10" r="1.8"/><path d="M20.5 16l-5-5-8.5 8.5"/>',
  layout: '<rect x="3.5" y="3.5" width="17" height="17" rx="1.5"/><path d="M3.5 9h17M9.5 20.5V9"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  contrast: `${circle}<path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>`,
  dots: '<path d="M5.5 12h.01M12 12h.01M18.5 12h.01"/>',
  play: '<path d="M7.5 5v14l11.5-7z"/>',
  chevronLeft: '<path d="M14.5 6l-6 6 6 6"/>',
  chevronRight: '<path d="M9.5 6l6 6-6 6"/>',
  expand: '<path d="M4 14.5V20h5.5M20 9.5V4h-5.5M4 20l6.5-6.5M20 4l-6.5 6.5"/>',
  reset: '<path d="M3.5 12a8.5 8.5 0 1 0 2.7-6.2L3.5 8.3"/><path d="M3.5 3.5v4.8h4.8"/>',
  video: '<rect x="2.5" y="6" width="13.5" height="12" rx="2"/><path d="M16 10.5l5.5-3v9l-5.5-3z"/>',
  map: '<path d="M9 4.5L3.5 6.5v13L9 17.5l6 2 5.5-2v-13L15 6.5z"/><path d="M9 4.5v13M15 6.5v13"/>',
};
export const icon = (name: string, className = "") => (shapes[name] ? `<svg class="icon${className ? ` ${className}` : ""}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${shapes[name]}</svg>` : "");

// The icon for a result, a severity, and a kind of problem.
export const resultIcon = (result: string | null | undefined) => icon(({
  fail: "fail", "runner-error": "fail", "needs-review": "review", inconclusive: "review", "manual-required": "review", incomplete: "review",
  advisory: "info", blocked: "blocked", waived: "blocked", pass: "pass", "scan-complete": "pass", observed: "eye", "browser-only": "eye", new: "info",
} as Record<string, string>)[result ?? ""] ?? "");
export const severityIcon = (level: string | null | undefined) => icon(level === "Critical" || level === "Serious" ? "review" : level ? "info" : "");
export const categoryIcon = (category: string) => icon(({
  "Heard by the screen reader": "speaker", "Names and labels": "tag", "Roles and states": "toggle", "Keyboard and focus": "keyboard",
  "Announcements and messages": "bell", "Images and media": "image", "Structure and reading order": "layout", "Pages, links and language": "link",
  "Colour and layout": "contrast", "Other checks": "dots",
} as Record<string, string>)[category] ?? "dots");

// One bar of a dashboard chart. tone colours the bar for a result or severity; the label and the count say the same.
export interface DashRow {
  value: string;
  label: string;
  count: number;
  tone?: string;
  icon?: string;
}
// One chart: key names the filter a bar sets (result, severity, pages, found, run, or category for the issue types).
export interface DashPanel {
  title: string;
  icon: string;
  key: string;
  rows: DashRow[];
}

// The dashboard: small bar charts of the issues by result, severity, kind of problem, page and the check that found
// them. Every bar is a button with its name and count in words, so the chart is its own table; pressing it filters
// the list below, and pressing it again clears that filter. A chart with one value only shows it.
export function dashboard(panels: DashPanel[], noun: string, intro = "") {
  const shown = panels.filter((panel) => panel.rows.length);
  if (!shown.length) return "";
  // Folded by default, so the report opens on the issues themselves; the counts are in the summary above it.
  return `<section class="dashboard" aria-labelledby="dash-title"><h2 id="dash-title" class="sr-only">Charts</h2><details class="dash-fold"><summary>${icon("layout")} <span>Charts</span> <span class="quiet small">by ${escape(shown.map((panel) => panel.title.replace(/^By /, "").toLowerCase()).join(", "))}</span></summary>
    <p class="quiet small">${escape(intro || `Choose a bar to show only those ${noun} below. Choose it again to show all.`)}</p>
    <div class="dash-grid">${shown.map((panel) => {
      const most = Math.max(...panel.rows.map((row) => row.count), 1);
      const live = panel.key === "category" || panel.rows.length > 1;
      return `<div class="dash-panel"><h3>${icon(panel.icon)} ${escape(panel.title)}</h3><ul class="bars">${panel.rows.map((row) => {
        const inner = `<span class="bar-label">${row.icon ?? ""}<span>${escape(row.label)}</span></span><span class="bar-track" aria-hidden="true"><span class="bar-fill${row.tone ? ` ${escape(row.tone)}` : ""}" style="width:${Math.max(4, Math.round((row.count / most) * 100))}%"></span></span><span class="bar-count">${row.count}<span class="sr-only"> ${escape(row.count === 1 ? noun.replace(/s$/, "") : noun)}</span></span>`;
        return `<li>${live ? `<button type="button" class="bar-row" data-set="${escape(panel.key)}:${escape(row.value)}" aria-pressed="false" title="${escape(`${row.label}: ${row.count}`)}">${inner}</button>` : `<span class="bar-row">${inner}</span>`}</li>`;
      }).join("")}</ul></div>`;
    }).join("")}</div></details></section>`;
}

export const dashboardCss = `
.dashboard{margin:.8rem 0 1.4rem}main>.dashboard:first-child{margin-top:0}.dash-fold>summary{cursor:pointer;display:inline-flex;align-items:center;gap:.4rem;font-weight:650;padding:.35rem .7rem;border:1px solid var(--line);border-radius:8px;background:var(--panel)}.dash-fold>summary .icon{color:var(--accent)}.dash-fold[open]>summary{margin-bottom:.6rem}.dashboard>h2{font-size:1.25rem;display:flex;align-items:center;gap:.45rem}.dashboard>h2 .icon{color:var(--accent)}.dashboard>p{margin:.2rem 0 .8rem}
.dash-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr));gap:.9rem;align-items:start}
.dash-panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:.9rem 1rem;box-shadow:var(--shadow);min-width:0}
.dash-panel h3{font-size:.95rem;display:flex;align-items:center;gap:.4rem;margin-bottom:.5rem}.dash-panel h3 .icon{color:var(--accent)}
.bars{list-style:none;padding:0;display:grid;gap:.25rem}
.bar-row{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(2.5rem,1fr) 2rem;gap:.6rem;align-items:center;width:100%;text-align:left;border:1px solid transparent;background:transparent;border-radius:8px;padding:.3rem .45rem;font-size:.86rem}
button.bar-row:hover{background:var(--soft);border-color:var(--line)}button.bar-row[aria-pressed=true]{background:var(--accent-bg);border-color:var(--accent);font-weight:650}
.bar-label{display:flex;gap:.35rem;align-items:center;min-width:0}.bar-label>span{overflow-wrap:anywhere}.bar-label .icon{color:var(--muted)}
.bar-track{height:.7rem;background:var(--soft);border-radius:4px;overflow:hidden}.bar-fill{display:block;height:100%;background:var(--accent);border-radius:0 4px 4px 0}
.bar-fill:is(.fail,.Critical,.Serious){background:var(--fail)}.bar-fill:is(.needs-review,.Moderate){background:var(--warn)}.bar-fill:is(.advisory,.Minor){background:var(--info)}.bar-fill.pass{background:var(--pass)}
.bar-count{text-align:right;font-variant-numeric:tabular-nums;font-weight:650}
@media(forced-colors:active){.bar-fill{background:CanvasText!important}}
`;
