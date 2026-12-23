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
  return `<details class="side-box types-box" open><summary><h2 id="types-title">Issue types</h2></summary>
    <p class="quiet small">Choose a type to show only those issues. Choose it again to show all.</p>
    <ul class="types" aria-labelledby="types-title">${groups.map(([category, items]) => `<li><button type="button" class="type-group" data-class="category:${escape(category)}" aria-pressed="false"><span>${escape(category)}</span> <span class="count">${items.reduce((sum, item) => sum + item.count, 0)}</span></button>
      <ul>${items.map((item) => `<li><button type="button" class="type" data-class="kind:${escape(item.kind)}" aria-pressed="false">${item.result ? `<span class="dot ${escape(item.result)}" aria-hidden="true"></span>` : ""}<span class="type-name">${escape(item.title)}${item.result ? `<span class="sr-only">, ${escape(words[item.result] ?? item.result)}</span>` : ""}</span> <span class="count">${item.count}</span></button></li>`).join("")}</ul></li>`).join("")}</ul></details>`;
}

// A search box for the sidebar.
export const searchField = (label: string) => `<div class="field"><label for="search">${escape(label)}</label><input id="search" type="search" autocomplete="off" placeholder="Rule, element or words"></div>`;

// A dropdown filter. options: [value, label]; the first option shows everything.
export function dropdown(key: string, label: string, options: [string, string][]) {
  if (options.length < 2) return "";
  return `<div class="field"><label for="filter-${escape(key)}">${escape(label)}</label><select id="filter-${escape(key)}" data-filter="${escape(key)}"><option value="">All</option>${options.map(([value, name]) => `<option value="${escape(value)}">${escape(name)}</option>`).join("")}</select></div>`;
}

// A screenshot that opens full size in a dialog. The image keeps its own description; the button adds what it does.
export function zoomable(image: string, caption: string, className = "") {
  if (!image) return "";
  return `<button type="button" class="zoom${className ? ` ${className}` : ""}" data-caption="${escape(caption)}">${image}<span class="zoom-hint" aria-hidden="true">Enlarge</span><span class="sr-only">, open full size</span></button>`;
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
    if (clear) clear.disabled = !filtering;
    if (status) status.textContent = 'Showing ' + shown + ' of ' + items.length + ' ${noun}';
    const none = document.querySelector('#no-match');
    if (none) none.hidden = shown > 0;
  }
  for (const select of selects) select.addEventListener('change', apply);
  search?.addEventListener('input', apply);
  for (const button of classes) button.addEventListener('click', () => { chosen = chosen === button.dataset.class ? '' : button.dataset.class; apply(); });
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
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important;animation:none!important}}
@media(max-width:64rem){.layout{grid-template-columns:minmax(0,1fr)}.side{position:static;max-height:none}}
@media print{.actions,.side,.skip,.zoom-hint,#viewer{display:none!important}.layout{display:block;padding:0}body{background:#fff}.top{border:0}details{display:block}}
`;
