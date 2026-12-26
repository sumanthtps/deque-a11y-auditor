import axe from "axe-core";
import { speechRules } from "./speech-rules.ts";
import type { Page } from "playwright";
import type { Finding } from "./types.ts";
import type { PageFinding } from "./discover.ts";
import { messageOf } from "./files.ts";

// Runs in the page before its own scripts. Recording starts only when marked.
function installRecorder() {
  let changed: boolean | null = null;
  const nodes = new Set<HTMLElement>();
  const before = new WeakSet();
  // Remember which elements receive click listeners. The page sees no difference.
  const listening = new WeakSet();
  const typing = new WeakSet();
  const { addEventListener } = EventTarget.prototype;
  EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, ...rest: [EventListenerOrEventListenerObject | null, (boolean | AddEventListenerOptions)?]) {
    if (type === "click" && this instanceof Element) listening.add(this);
    if (/^key(?:down|up|press)$/.test(type) && this instanceof Element) typing.add(this);
    return addEventListener.call(this, type, ...rest);
  };
  const liveSelector = "[aria-live],[role=status],[role=alert],[role=log]";
  new MutationObserver((records) => {
    if (!changed) return;
    for (const { type, target, addedNodes } of records) {
      const touched = type === "characterData" ? [target] : addedNodes;
      for (const node of touched) {
        const element = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement) as HTMLElement | null;
        if (element) nodes.add(element);
      }
    }
  }).observe(document, { childList: true, characterData: true, subtree: true });
  window.__speechRecorder = {
    start() {
      changed = true;
      for (const region of document.querySelectorAll<HTMLElement>(liveSelector)) before.add(region);
    },
    changes: () => [...nodes].filter((node) => node.isConnected),
    // Forgets earlier changes, so the next look sees only what one action changed.
    reset: () => nodes.clear(),
    clickable: (element: Element) => listening.has(element),
    typed: (element: Element) => typing.has(element),
    existed: (region: Element) => before.has(region),
  };
}

// Serialized into the page, so every helper must stay inside this function.
function collect() {
  // Build and read the tree in one task, so a page that is still changing cannot invalidate it.
  window.axe.teardown();
  window.axe.setup(document);
  const { text, dom, aria } = window.axe.commons;
  const clean = (value?: string | null) => (value ?? "").replace(/\s+/g, " ").trim();
  const squash = (value?: string | null) => clean(value).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  // Children of a shadow host that no slot displays are not rendered, so axe has no entry for them.
  // Read as form controls, since the checks below look at type, labels, name, form, and placeholder where they exist.
  type Control = HTMLInputElement;
  const all = (selector: string, root: ParentNode | null = document) => [...(root ?? document).querySelectorAll<Control>(selector)].filter((element) => window.axe.utils.getNodeFromTree(element));
  const groupBy = <T, K>(items: T[], key: (item: T) => K) => Map.groupBy(items, key);
  const ownWords = (element: Element) => [...element.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE).map((child) => (child as Text).data).join(" ");
  const exposed = (element: Element) => dom.isVisibleToScreenReaders(element);
  // Content that can be scrolled into view counts as visible, including inside a scrolling panel.
  const seen = new WeakMap<Element, boolean>();
  const overlaps = (a: DOMRect, b: DOMRect) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
  function reachable(element: Element): boolean {
    if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    let box = element.getBoundingClientRect();
    if (!box.width || !box.height) return [...element.children].some(onScreen);
    let { position } = getComputedStyle(element);
    for (let current: Element | null = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      const own = current.getBoundingClientRect();
      if (/^rect\(0(?:px)?,? 0(?:px)?,? 0(?:px)?,? 0(?:px)?\)$/.test(style.clip) || /^inset\((?:50|100)%/.test(style.clipPath)) return false;
      if (current === element || current === document.body || current === document.documentElement) continue;
      // An absolutely positioned box ignores the overflow of ancestors that do not position it.
      if (position === "fixed" || (position === "absolute" && style.position === "static")) continue;
      const overflow = `${style.overflowX} ${style.overflowY}`;
      if (/auto|scroll/.test(overflow)) box = own;
      else if (/hidden|clip/.test(overflow) && (own.width <= 1 || own.height <= 1 || !overlaps(box, own))) return false;
      position = style.position;
    }
    return box.width > 1 && box.height > 1 && box.right + window.scrollX > 0 && box.bottom + window.scrollY > 0;
  }
  function onScreen(element: Element) {
    if (!seen.has(element)) seen.set(element, reachable(element));
    return seen.get(element)!;
  }
  const nameOf = (element: Element) => clean(text.accessibleText(element));
  function shown(element: Element, announcedOnly = false) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    while (walker.nextNode()) {
      const { parentElement, data } = walker.currentNode as Text;
      if (!parentElement) continue;
      if (data.trim() && !parentElement.matches("title,desc,option") && onScreen(parentElement)
        && (!announcedOnly || exposed(parentElement))) parts.push(data);
    }
    return clean(parts.join(" "));
  }
  const roleOf = (element: Element) => aria.getRole(element) ?? "";
  const controls = "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=combobox],[role=textbox],[role=slider],[role=treeitem]";
  const headings = "h1,h2,h3,h4,h5,h6,[role=heading]";
  const dialogs = "dialog[open],[role=dialog],[role=alertdialog]";
  const findings: Finding[] = [];
  const quote = (value: string) => `"${value.length > 90 ? `${value.slice(0, 90)}…` : value}"`;
  const emit = (rule: string, elements: Element | Element[], summary: string, options: Partial<Finding> = {}) => {
    const list = [elements].flat();
    const clone = list[0].cloneNode(false) as Element;
    clone.removeAttribute("value");
    const role = roleOf(list[0]);
    findings.push({
      rule, summary, count: list.length, ...options,
      targets: list.slice(0, 10).map((element) => window.axe.utils.getSelector(element)),
      html: clone.outerHTML.slice(0, 1200),
      computed: exposed(list[0]) ? { name: nameOf(list[0]), role } : null,
    });
  };

  const active = all(controls).filter((element) => exposed(element));
  for (const element of active) {
    const name = nameOf(element);
    const isField = element.matches("input,select,textarea");
    const labels = isField || element.labels?.length ? [...element.labels ?? []].filter(onScreen).map((item) => shown(item)).join(" ") : "";
    const visible = labels || (isField ? "" : shown(element));
    // Icon fonts draw a picture from a word, so that word is not a visible label.
    const icon = [element, ...element.querySelectorAll<HTMLElement>("*")].some((item) => /icon|symbol|awesome|glyph/i.test(getComputedStyle(item).fontFamily));
    const brackets = /\([^)]*\)/g;
    const label = visible.replace(brackets, " ");
    if (name && !icon && (squash(label).length > 1 || /^\d$/.test(squash(label)))) {
      const has = (value: string) => squash(name).includes(squash(value));
      const tokens = (value: string) => ` ${(clean(value).normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ")} `;
      // A name built from the content can only differ through hidden or relabeled parts, so a person decides.
      const replaced = isField || element.matches("[aria-label],[aria-labelledby]");
      // Inline markup can split a word in the visible text ("<b>S</b>ave"), so innerText is read too.
      const readings = [visible, label, element.innerText ?? visible, (element.innerText ?? visible).replace(brackets, " ")].filter((value) => squash(value));
      if (!has(visible) && !has(label)) {
        const announced = isField ? "" : shown(element, true);
        const certain = replaced && visible.length <= 80 && !(squash(announced).length > 1 && has(announced));
        emit("sr-label-in-name", element, `Visible label ${quote(visible)} is missing from the accessible name ${quote(name)}.`, certain ? {} : { result: "needs-review" });
      } else if (replaced && !readings.some((value) => tokens(name).includes(tokens(value)))) {
        // Inline markup can split a word, so this difference needs a person.
        emit("sr-label-in-name", element, `The words of the visible label ${quote(visible)} are not whole words in the accessible name ${quote(name)}.`, { result: "needs-review" });
      } else if (replaced && !readings.some((value) => tokens(name).startsWith(tokens(value)))) {
        // WCAG passes a name that contains the label, but voice control works best when the name starts with it.
        emit("sr-voice-control-name", element, `The accessible name ${quote(name)} does not start with the visible label ${quote(visible)}, so "click ${clean(visible)}" may not work with Voice Control on a Mac, iPhone, or iPad.`);
      }
    }
    // A title is spoken as the description, so an icon glyph with a title is still understandable.
    const explained = squash(element.title) && squash(element.title) !== squash(name);
    if (name && !squash(name) && !explained && !/\p{Extended_Pictographic}/u.test(name)) {
      emit("sr-symbol-name", element, `The accessible name is only ${quote(name)}.`,
        /^[\s.,:;|_…\-–—]+$/.test(name) ? {} : { result: "needs-review" });
    }
    // Browsers ignore a title on a plain element inside the control, so a screen reader falls back to the address.
    if (name && !isField && !element.matches("[aria-label],[aria-labelledby],[title]") && !squash(element.textContent)
      && !element.querySelector<HTMLElement>("img,svg,[role=img],[aria-label],[aria-labelledby],input") && element.querySelector<HTMLElement>("[title]")) {
      emit("sr-nested-title", element, `The only name, ${quote(name)}, is a title on an element inside the control.`);
    }
    const image = all("img[alt]:not([alt='']),svg[aria-label],[role=img][aria-label]", element).find((item) => {
      const alt = squash(nameOf(item));
      // Spoken twice only if the name itself holds it twice. An aria-label on the control replaces the image text.
      return exposed(item) && alt && !isField && squash(visible).includes(alt) && squash(name).split(alt).length > 2;
    });
    if (image) emit("sr-redundant-image-name", element, `The image name ${quote(nameOf(image))} repeats the control text. Computed name: ${quote(name)}.`);

    const stateful = ["aria-pressed", "aria-selected", "aria-checked", "aria-current", "aria-expanded"].some((attribute) => element.hasAttribute(attribute));
    const styled = [...element.classList].find((value) => /^(?:is-)?(?:active|selected|checked|toggled)$/i.test(value))
      ?? (/^(?:on|off|active|inactive|checked|unchecked)$/.test(element.dataset.state ?? "") ? `data-state=${element.dataset.state}` : null);
    if (styled && !stateful && !element.matches("input,select,textarea,summary")) {
      emit("sr-state-not-exposed", element, `The styling uses ${quote(styled)}, but no ARIA state is present.`);
    }
    const popup = /^(?:true|menu|listbox|tree|grid)$/.test(element.getAttribute("aria-haspopup") ?? "") ? "aria-haspopup"
      : element.matches("[data-toggle=dropdown],[data-bs-toggle=dropdown]") ? "A dropdown toggle attribute" : null;
    if (popup && !element.hasAttribute("aria-expanded")) {
      emit("sr-popup-state", element, `${popup} is present without aria-expanded.`);
    }
    if (element.getAttribute("aria-invalid") === "true") {
      const refs = `${element.getAttribute("aria-describedby") ?? ""} ${element.getAttribute("aria-errormessage") ?? ""}`.split(/\s+/);
      if (!refs.some((id) => id && clean(document.getElementById(id)?.textContent))) {
        emit("sr-error-not-linked", element, "The field is invalid, but no populated description or error message is referenced.");
      }
    }
    // A name in another script than the page, with no lang, is read with the wrong voice.
    const nameScript = name && !element.closest<HTMLElement>("[lang]:not(html)") && (/[\p{Script=Devanagari}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Greek}]{2}/u.exec(name)?.[0]);
    if (nameScript && /^(?:en|fr|de|es|it|pt|nl|sv|da|fi|pl)(?:-|$)/i.test(document.documentElement.lang) && !squash(visible).includes(squash(name))) {
      emit("sr-language-name", element, `The accessible name ${quote(name)} is in another script than the page (lang=${quote(document.documentElement.lang)}), and nothing marks its language.`);
    }
    if (isField && /\*\s*$/.test(labels) && !element.required && element.getAttribute("aria-required") !== "true") {
      emit("sr-required-state", element, `The label ${quote(labels)} marks the field as required, but the field does not expose it.`);
    }
  }

  const buttons = active.filter((element) => ["button", "combobox", "textbox"].includes(roleOf(element))
    && nameOf(element) && !element.hasAttribute("aria-describedby"));
  for (const [key, group] of groupBy(buttons, (element: HTMLElement) => `${roleOf(element)} ${nameOf(element)}`)) {
    if (group.length > 1) emit("sr-repeated-name", group, `${group.length} controls are exposed as ${quote(key)}.`);
  }

  // An anchor with another role, such as a menu item, is not announced as a link.
  const links = active.filter((element) => element.matches("a[href]") && roleOf(element) === "link");
  const vague = /^(?:click here|click|here|there|more|read more|learn more|view|view more|details|see more|link|this|this link|page|this page|site|website|web ?site|article|continue reading)$/i;
  for (const element of active.filter((item) => roleOf(item) === "button" && /^(?:click|click me|click here|press|press here|button|btn|image|icon|here|this)$/i.test(nameOf(item)))) {
    emit("sr-vague-name", element, `The button is announced as ${quote(nameOf(element))}.`);
  }
  const dead = links.filter((element) => /^(?:#|javascript:.*)?$/i.test((element.getAttribute("href") ?? "").trim()) && !/\btop\b/i.test(nameOf(element))
    && !element.matches("[role]:not([role=link])"));
  if (dead.length) emit("sr-link-as-button", dead, `${dead.length} link${dead.length === 1 ? " has" : "s have"} no destination, so ${dead.length === 1 ? "it acts" : "they act"} as a button but ${dead.length === 1 ? "is" : "are"} announced as a link.`);
  if (window === window.top && links.length >= 5) {
    const skip = active.slice(0, 3).some((element) => /^#./.test(element.getAttribute("href") ?? ""));
    const reachable = all("main,[role=main]").some(exposed) || all(headings).some((element) => exposed(element) && nameOf(element));
    if (!skip && !reachable) emit("sr-no-bypass", document.body, "The page has no skip link, main landmark, or heading.", { computed: null });
    // A skip link that lands before the page's own menu, with no heading or main region after it to jump to, skips
    // only what comes before it (the W3C demo's wrapper skip link lands before the demo's menu).
    const skipLink = active.slice(0, 3).find((element) => /^#./.test(element.getAttribute("href") ?? ""));
    const landing = skipLink ? document.getElementById(decodeURIComponent((skipLink.getAttribute("href") ?? "").slice(1))) : null;
    const after = (element: Element) => Boolean(landing && (landing === element || landing.contains(element) || landing.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (landing && !all(`main,[role=main],${headings}`).some((element) => exposed(element) && after(element))) {
      const following = links.filter(after);
      if (following.length >= 5) emit("sr-no-bypass", skipLink!, `The skip link ${quote(nameOf(skipLink!))} lands before ${following.length} links, and no heading or main region follows it, so the page's own menu cannot be skipped.`, { computed: null });
    }
  }
  // SVG links expose an object as href, and a malformed address cannot be resolved.
  const destination = (element: HTMLElement) => {
    const address = element.getAttribute("href") ?? "";
    return URL.canParse(address, document.baseURI) ? new URL(address, document.baseURI).href : address;
  };
  // The context that counts for link purpose: the link's sentence, paragraph, list item, or table cell, or a description.
  const contextOf = (element: HTMLElement) => {
    const block = element.closest<HTMLElement>("p,li,td,th,dd,figcaption,[role=cell],[role=gridcell],[role=listitem],[role=rowheader],[role=columnheader]");
    const around = block ? clean(shown(block).replace(shown(element), " ")) : "";
    const described = (element.getAttribute("aria-describedby") ?? "").split(/\s+/)
      .map((id: string) => clean(document.getElementById(id)?.textContent)).join(" ");
    // The heading of the article or section the link is in also counts (WCAG technique H80).
    const section = element.closest<HTMLElement>("article,section,[role=article],[role=region]");
    const heading = section?.querySelector<HTMLElement>(headings);
    return clean(`${around} ${described} ${element.title ?? ""} ${heading ? nameOf(heading) : ""}`);
  };
  const words = (value: string) => (value.match(/\p{L}{3,}/gu) ?? []).length;
  for (const [name, group] of groupBy(links.filter(nameOf), nameOf)) {
    const destinations = new Set(group.map(destination));
    if (vague.test(name)) {
      const bare = group.filter((element) => words(contextOf(element)) < 2);
      const placed = group.filter((element) => !bare.includes(element));
      if (bare.length) emit("sr-link-no-context", bare, `The link is announced as ${quote(name)}, and nothing in its sentence, list item, or table cell says where it goes.`);
      if (placed.length) emit("sr-link-purpose", placed, `The link is announced as ${quote(name)}, with the context ${quote(contextOf(placed[0]))}. Check that this context says where it goes.`);
    } else if (destinations.size > 1) emit("sr-link-purpose", group, `${group.length} links named ${quote(name)} lead to ${destinations.size} destinations.`);
  }

  const decorative = [];
  for (const image of all("img[alt]:not([alt='']),[role=img][aria-label]").filter(exposed)) {
    const name = nameOf(image);
    if (/^[^\s]+\.(?:png|jpe?g|gif|svg|webp|avif)$/i.test(name)) {
      emit("sr-placeholder-alt", image, `The alternative text is the file name ${quote(name)}.`,
        image.closest<HTMLElement>("a[href],button,[role=button],[role=link]") ? { checkpoint: "1.1.1.a" } : {});
    } else if (/^(?:decorative(?: (?:icon|image|graphic))?|spacer|placeholder|alt(?: text)?)$/i.test(name)) {
      emit("sr-placeholder-alt", image, `The alternative text is ${quote(name)}, which is announced but says nothing.`, { checkpoint: "1.1.1.d" });
    } else if (/^(?:(?:horizontal|vertical|decorative|gradient|thin|grey|gray|black|blue) )*(?:line|rule|divider|separator|border|gradient|bullet|swirl|shadow|background)(?: (?:graphic|image|icon|line|gif|png))?$/i.test(name)
        || (image.offsetWidth >= 100 && image.offsetHeight > 0 && image.offsetHeight <= 12 && !image.closest<HTMLElement>(controls))) {
      decorative.push(image);
    } else if (/^(?:image|img|photo|picture|icon|graphic|logo)\s*\d*$/i.test(name)) {
      emit("sr-placeholder-alt", image, `The alternative text is only ${quote(name)}.`, { result: "needs-review" });
    }
  }
  if (decorative.length) emit("sr-decorative-alt", decorative, `${decorative.length} image${decorative.length === 1 ? " looks" : "s look"} decorative but ${decorative.length === 1 ? "is" : "are"} announced as ${quote(nameOf(decorative[0]))}.`);
  const icons = all("svg").filter((element) => exposed(element) && onScreen(element) && !element.parentElement?.closest<HTMLElement>("svg")
    && !element.matches("[role=presentation],[role=none],[role=img]") && !nameOf(element) && !clean(element.textContent)
    && !element.closest<HTMLElement>("[role=img]"));
  if (icons.length) emit("sr-exposed-svg", icons, `${icons.length} SVG element${icons.length === 1 ? " has" : "s have"} no name and no aria-hidden.`);

  // Read styles that can carry meaning a screen reader does not receive.
  const meaning = /(?:^|[^a-z])(warning|important|alert|error|danger|success|required|caution|failed|invalid)(?=[^a-z]|$)/i;
  for (const element of all("body *").filter((item) => exposed(item) && onScreen(item))) {
    const own = getComputedStyle(element);
    const url = /url\("?([^")]+)/.exec(own.backgroundImage)?.[1];
    const word = url && !url.startsWith("data:") && meaning.exec(url.split(/[?#]/)[0].split("/").pop() ?? "")?.[1];
    if (word && !element.matches("[role=img]") && !`${shown(element)} ${nameOf(element)}`.toLowerCase().includes(word.toLowerCase())) {
      emit("sr-css-image", element, `The background image "${url.split(/[?#]/)[0].split("/").pop()}" suggests ${quote(word)}, but the text does not say so.`);
    }
    for (const side of ["::before", "::after"]) {
      const added = /^"((?:[^"\\]|\\.)*)"( \/ .*)?$/.exec(getComputedStyle(element, side).content);
      // An alternative after the slash means the author already decided what is announced.
      if (added && !added[2] && /\p{L}{3}/u.test(added[1])) emit("sr-css-text", element, `${quote(added[1])} is added by the ${side} rule.`);
    }
  }

  const isPointer = (element: HTMLElement | null) => Boolean(element) && getComputedStyle(element!).cursor === "pointer";
  // React keeps its handlers in a property on the element instead of a DOM listener.
  const hasClickHandler = (element: HTMLElement) => typeof element.onclick === "function" || window.__speechRecorder?.clickable(element) || Object.keys(element).some((key) =>
    /^__react(?:Props|EventHandlers)\$/.test(key) && typeof (element as unknown as Record<string, { onClick?: unknown } | undefined>)[key]?.onClick === "function");
  const clickable: HTMLElement[] = [];
  for (const element of all("body *")) {
    if (!(element instanceof HTMLElement)) continue;
    const handled = hasClickHandler(element);
    if (!handled && (!isPointer(element) || isPointer(element.parentElement))) continue;
    if (element.closest<HTMLElement>(`${controls},label`) || element.querySelector<HTMLElement>(controls) || !onScreen(element)) continue;
    if (element.matches("[role]:not([role=none],[role=presentation],[role=img])") || clickable.some((parent) => parent.contains(element))) continue;
    clickable.push(element);
  }
  // One component repeated many times is one problem to fix.
  for (const alike of groupBy(clickable, (element: HTMLElement) => `${element.localName} ${element.className} in ${element.parentElement?.className}`).values()) {
    for (const group of alike.length > 3 ? [alike] : alike.map((element) => [element])) {
      const [element] = group;
      const focusable = element.closest<HTMLElement>("[tabindex]:not([tabindex^='-'])");
      const label = quote(shown(element) || nameOf(element) || nameOf(element.querySelector<HTMLElement>("img") ?? element) || "Unlabeled content");
      emit("sr-clickable-no-role", group, `${label}${group.length > 1 ? ` and ${group.length - 1} similar elements` : ""} ${hasClickHandler(element) ? (group.length > 1 ? "have" : "has") + " a click handler" : (group.length > 1 ? "use" : "uses") + " a pointer cursor"}, but no control role${focusable ? ", so focus lands there without saying what it is" : " or focus"}.`);
    }
  }

  for (const list of all("[role=tablist]").filter(exposed)) {
    const tabs = all("[role=tab]", list);
    if (tabs.length && !tabs.some((tab) => tab.getAttribute("aria-selected") === "true")) {
      emit("sr-tabs-no-selection", list, `None of the ${tabs.length} tabs has aria-selected="true".`);
    }
  }
  for (const dialog of all(dialogs).filter((element) => exposed(element) && onScreen(element))) {
    if (dialog.matches(":modal") || dialog.getAttribute("aria-modal") === "true") continue;
    const behind = active.filter((element) => !dialog.contains(element));
    if (behind.length) emit("sr-dialog-not-modal", dialog, `${behind.length} controls outside the open dialog are still exposed.`);
  }

  // Compare the order of neighboring blocks in the code with where they are shown.
  const rightToLeft = (element: HTMLElement) => getComputedStyle(element).direction === "rtl";
  const onlyControls = (element: HTMLElement) => element.matches(controls)
    || squash(all(controls, element).filter((item) => !item.parentElement?.closest(controls)).map((item) => shown(item)).join("")) === squash(shown(element));
  const disordered: { parent: HTMLElement; read: HTMLElement[] }[] = [];
  for (const parent of all("body, body *")) {
    if (parent.children.length < 2 || parent.closest<HTMLElement>("svg,select,table[role=grid]") || disordered.length >= 30) continue;
    const blocks = [...parent.children].filter((element): element is HTMLElement => element instanceof HTMLElement && onScreen(element) && exposed(element) && squash(shown(element)).length > 2
      && !["fixed", "sticky"].includes(getComputedStyle(element).position));
    const backward = blocks.slice(1).flatMap((next, index) => {
      const [a, b] = [blocks[index].getBoundingClientRect(), next.getBoundingClientRect()];
      const shared = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const sameRow = shared >= Math.min(a.height, b.height) / 2;
      const beside = rightToLeft(parent) ? b.left >= a.right - 2 : b.right <= a.left + 2;
      const above = b.bottom <= a.top + 2 && Math.min(a.right, b.right) > Math.max(a.left, b.left);
      // The order of a pair of buttons rarely changes the meaning of the page.
      return (above || (sameRow && beside)) && !(onlyControls(blocks[index]) && onlyControls(next)) ? [[blocks[index], next]] : [];
    });
    if (backward.length) disordered.push({ parent, read: [...new Set(backward.flat())] });
  }
  for (const alike of Map.groupBy(disordered, ({ parent }) => `${parent.localName} ${parent.className}`).values()) {
    const [{ parent, read }] = alike;
    const seenOrder = [...read].sort((x, y) => {
      const [a, b] = [x.getBoundingClientRect(), y.getBoundingClientRect()];
      const sameRow = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= Math.min(a.height, b.height) / 2;
      return sameRow ? (rightToLeft(parent) ? b.left - a.left : a.left - b.left) : a.top - b.top;
    });
    if (seenOrder.every((element, index) => element === read[index])) continue;
    const brief = (items: Element[]) => items.slice(0, 5).map((element) => quote(shown(element).slice(0, 40))).join(", then ");
    emit("sr-reading-order", alike.map((group) => group.parent), `Read as ${brief(read)}. Shown as ${brief(seenOrder)}.${alike.length > 1 ? ` The same layout appears ${alike.length} times.` : ""}`,
      // The guideline lists a matching order as a best practice. A longer reversed run can change the meaning.
      read.length > 2 ? {} : { result: "advisory" });
  }

  const exposedText = squash(all("body *").filter((element) => exposed(element))
    .map((element) => ownWords(element)
      + (element.getAttribute("aria-label") ?? "") + (element.getAttribute("alt") ?? "")).join(" "));
  for (const element of all("[aria-hidden=true]")) {
    if (element.parentElement?.closest<HTMLElement>("[aria-hidden=true]") || !onScreen(element)) continue;
    // Background hidden on purpose while a modal dialog is open.
    if (all(dialogs).some((dialog) => exposed(dialog) && !element.contains(dialog)) && element.querySelector<HTMLElement>(controls)) continue;
    const visible = shown(element);
    if (squash(visible).length > 2 && !exposedText.includes(squash(visible))) {
      emit("sr-hidden-visible-text", element, `${quote(visible)} is visible, but is inside aria-hidden="true" and is not repeated in exposed text.`);
    }
  }

  const options = active.filter((element) => ["radio", "checkbox"].includes(roleOf(element)) && element.getAttribute("name"));
  // Check boxes for one question often get a name each with a shared start ("major_cs", "major_eng" on the UW demo,
  // or "topics[]"), so they are grouped by that start.
  const family = (element: HTMLElement) => {
    const name = element.getAttribute("name") ?? "";
    const stem = roleOf(element) === "checkbox" ? name.replace(/(?:\[\]|[_-][^_-]+)$/, "") : name;
    return `${roleOf(element)} ${stem.length >= 3 ? stem : name}`;
  };
  for (const [key, group] of groupBy(options, family)) {
    const named = (element: HTMLElement) => {
      for (let group = element.closest<HTMLElement>("fieldset,[role=group],[role=radiogroup]"); group;
        group = group.parentElement?.closest<HTMLElement>("fieldset,[role=group],[role=radiogroup]") ?? null) if (nameOf(group)) return true;
      return false;
    };
    if (group.length > 1 && !group.every(named)) emit("sr-ungrouped-options", group, `${group.length} options in ${quote(key)} have no named group.`);
  }

  const unnamed = all("fieldset").filter((element) => exposed(element) && onScreen(element) && !nameOf(element)
    && !element.matches("[role=none],[role=presentation]"));
  if (unnamed.length) emit("sr-group-unnamed", unnamed, `${unnamed.length} fieldset${unnamed.length === 1 ? " has" : "s have"} no legend text or other name.`);
  for (const field of active.filter((element) => element.matches("input:not([type=submit],[type=button],[type=reset],[type=image],[type=radio],[type=checkbox]),select,textarea"))) {
    const described = (field.getAttribute("aria-describedby") ?? "").split(/\s+/).some((id: string) => id && clean(document.getElementById(id)?.textContent));
    const hint = !described && [...field.parentElement?.children ?? []].find((element) => element !== field && onScreen(element) && shown(element)
      && [...element.classList].some((token) => /(?:^|[-_])(?:hint|help|helper|help-?text|description|instructions?)(?:$|[-_])/i.test(token)));
    // With several fields in one container, the hint cannot be tied to one of them.
    if (hint && field.parentElement?.querySelectorAll("input,select,textarea").length === 1 && !squash(nameOf(field)).includes(squash(shown(hint)))) {
      emit("sr-hint-not-linked", field, `The hint ${quote(shown(hint))} is not referenced by the field ${quote(nameOf(field))}.`);
    }
  }
  const generic = new Set(["please", "enter", "your", "form", "field", "fields", "below", "with", "this", "that", "have", "from", "correct", "error", "errors", "required"]);
  for (const form of all("form").filter((element) => exposed(element) && onScreen(element))) {
    const fields = [...(form as unknown as HTMLFormElement).elements].filter((element) => element.matches("input:not([type=hidden],[type=submit],[type=button],[type=image],[type=reset]),select,textarea"));
    const messages = "[role=alert],[class*=error i],[id*=error i],[class*=validation i],[class*=alert i]";
    const summary = all(messages, form.parentElement).find((element) =>
      !element.contains(form) && !element.querySelector<HTMLElement>("input,select,textarea") && !element.matches("input,select,textarea")
      && onScreen(element) && squash(shown(element)) && (element.matches("[id*=error i],[class*=error i]") || /\b(?:errors?|invalid|incorrect|problems?)\b/i.test(shown(element))));
    if (!summary || !fields.length || fields.some((element) => element.getAttribute("aria-invalid") === "true")) continue;
    const said = all(messages, form.parentElement)
      .filter((element) => !element.contains(form) && !element.querySelector<HTMLElement>("input,select,textarea") && onScreen(element)).map((item) => shown(item)).join(" ").toLowerCase();
    const named = fields.some((element) => (nameOf(element).toLowerCase().match(/\p{L}{4,}/gu) ?? []).some((word: string) => !generic.has(word) && said.includes(word)));
    if (!named) emit("sr-error-not-identified", summary, `The message ${quote(shown(summary))} does not name a field, and no field is marked invalid.`);
  }

  const textElements = all("body *").filter((element) => exposed(element) && onScreen(element)
    && [...element.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && clean((child as Text).data)));
  const sizes = new Map<number, number>();
  // Buttons and menus often use a smaller size than the text people read.
  const prose = textElements.filter((element) => !element.closest<HTMLElement>(controls));
  for (const element of prose.length ? prose : textElements) {
    const size = parseFloat(getComputedStyle(element).fontSize);
    // Own text only: a container must not be credited with the text of its children.
    const own = ownWords(element);
    sizes.set(size, (sizes.get(size) ?? 0) + clean(own).length);
  }
  const bodySize = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 16;
  const isBold = (cell: Element) => textElements.filter((element) => cell.contains(element))
    .every((element) => Number(getComputedStyle(element).fontWeight) >= 600);
  const tables = (selector: string) => all(selector) as unknown as HTMLTableElement[];
  // A data table without header cells, as on the UW Accessible University demo: at least three rows of three
  // or more cells, where most cells past the first row and column are figures.
  const numberGrid = (table: HTMLTableElement) => {
    const grid = [...table.rows].map((row) => [...row.cells].filter((cell) => shown(cell)));
    const body = grid.slice(1).flatMap((row) => row.slice(1)).map((cell) => shown(cell).trim()).filter(Boolean);
    const figures = body.filter((text) => /\d/.test(text) && /^[-+$€£¥%.,:\s\d]+$/.test(text));
    return grid.filter((row) => row.length >= 3).length >= 3 && body.length >= 6 && figures.length / body.length >= 0.6;
  };
  const unmarkedTables = tables("table").filter((table) => {
    if (!exposed(table) || table.matches("[role=presentation],[role=none]")) return false;
    if (table.querySelector<HTMLElement>("table,th,[role=columnheader],[role=rowheader]")) return false;
    const [first, ...rest] = [...table.rows].map((row) => [...row.cells].filter((cell) => shown(cell)));
    // Cells in a thead were meant as headers, whatever they look like.
    if (table.tHead?.rows.length && first?.length > 1 && rest.flat().length) return true;
    if (first?.length > 1 && first.every((cell) => shown(cell).length <= 60 && isBold(cell)) && rest.flat().some((cell) => !isBold(cell))) return true;
    return numberGrid(table);
  });
  for (const table of unmarkedTables) {
    const why = table.tHead?.rows.length ? "The thead contains headers" : numberGrid(table) ? "The table is a grid of figures with labels along its edges" : "The first row is styled as headers";
    emit("sr-table-headers", table, `${why}, but the table has no header cells, so a screen reader cannot say which label goes with a figure.`);
  }
  for (const table of tables("table").filter((element) => exposed(element) && !element.querySelector<HTMLElement>("table"))) {
    const common = /^(?:age|day|yes|no|id|all|new|old|top|key|tag|sum|min|max|job|who|why|how|end|url|pdf|usa|uk|us|eu|\p{Lu})$/iu;
    const short = [...table.rows].flatMap((row) => [...row.cells]).filter((cell) => {
      const value = shown(cell);
      // In a grid of figures with no header cells, the labels along the edges act as its headers (UW demo).
      const edge = numberGrid(table) && ((cell.parentElement as HTMLTableRowElement).rowIndex === 0 || (cell as HTMLTableCellElement).cellIndex === 0);
      return (cell.matches("th") || isBold(cell) || edge) && /^(?:\p{Lu}{2,5}|\p{Lu}\p{Ll}{1,2}\.?)$/u.test(value) && !common.test(value)
        && !cell.querySelector<HTMLElement>("abbr[title]") && !cell.matches("[abbr],[aria-label],[title]");
    });
    const distinct = [...new Set(short.map((item) => shown(item)))];
    if (distinct.length >= 3) emit("sr-abbreviation", short, `Header cells use short forms with no expansion: ${distinct.slice(0, 8).join(", ")}.`);
  }
  const unexplained = all("abbr:not([title]),acronym:not([title])").filter((element) => exposed(element) && shown(element).length > 1
    && !new RegExp(`\\(\\s*${shown(element).replace(/[^\p{L}\p{N} ]/gu, "\\$&")}\\s*\\)`, "u").test(document.body.innerText)
    && !/^\s*\(/.test(element.nextSibling?.textContent ?? ""));
  if (unexplained.length) emit("sr-abbreviation", unexplained, `${[...new Set(unexplained.map((item) => shown(item)))].slice(0, 8).join(", ")} is marked as an abbreviation, but has no expansion.`);
  const visualHeadings = textElements.filter((element) => {
    if (element.closest<HTMLElement>(`${headings},${controls},label,legend,th,caption,[role=columnheader],[role=img]`) || element.querySelector<HTMLElement>(controls)) return false;
    if (unmarkedTables.some((table) => table.contains(element))) return false;
    const style = getComputedStyle(element);
    const size = parseFloat(style.fontSize);
    const value = shown(element);
    // A heading names what follows it in a few words. A sentence in larger type (a lead paragraph, a promotion)
    // is not one, so a paragraph of more than eight words is left out.
    const words = value.split(/\s+/).filter((word: string) => /\p{L}/u.test(word)).length;
    if (element.localName === "p" && words > 8) return false;
    return value.length > 2 && value.length <= 80 && !/[.,:;!?]$/.test(value) && /\p{L}/u.test(value)
      && ((size >= bodySize && [...element.classList].some((token) => /(?:^|[-_])(?:heading|title)$/i.test(token)))
        || size >= bodySize * 1.2 || (size >= bodySize * 1.1 && Number(style.fontWeight) >= 600));
  });
  for (const element of visualHeadings.slice(0, 15)) {
    emit("sr-visual-heading", element, `${quote(shown(element))} is ${getComputedStyle(element).fontSize} against ${bodySize}px body text, but is not a heading.`);
  }
  const repeatedHeadings = [...groupBy(all(headings).filter((element) => exposed(element) && nameOf(element)),
    (element: HTMLElement) => `${element.localName} ${nameOf(element)}`).values()].filter((group) => group.length > 1);
  if (repeatedHeadings.length) {
    emit("sr-repeated-heading", repeatedHeadings.flat(), `Repeated headings: ${repeatedHeadings.slice(0, 8).map((group) => `${quote(nameOf(group[0]))} (${group.length} times)`).join(", ")}.`);
  }
  for (const heading of all(headings).filter((element) => exposed(element) && onScreen(element))) {
    if (nameOf(heading).length > 120) emit("sr-long-heading", heading, `The heading is ${nameOf(heading).length} characters long: ${quote(nameOf(heading))}.`);
    const visible = shown(heading);
    if (heading.matches("[aria-label],[aria-labelledby]") && visible && nameOf(heading) && !squash(nameOf(heading)).includes(squash(visible))) {
      emit("sr-heading-name", heading, `Visible heading ${quote(visible)} is announced as ${quote(nameOf(heading))}.`);
    }
  }
  const bullets = textElements.filter((element) => /^\s*[•◦▪‣·]/.test(element.textContent) && !element.closest<HTMLElement>("li,[role=listitem]"));
  for (const [parent, group] of groupBy(bullets, (element: HTMLElement) => element.parentElement)) {
    if (parent && group.length > 1) emit("sr-visual-list", parent, `${group.length} adjacent items start with a typed bullet.`);
  }

  // Lines separated by br that each start with the same typed marker.
  for (const parent of new Set(all("br").map((element) => element.parentElement))) {
    if (!parent || !exposed(parent) || !onScreen(parent) || parent.closest<HTMLElement>("pre,code,address,[role=list],li")) continue;
    const lines = [...parent.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE && clean((child as Text).data)).map((child) => clean((child as Text).data));
    const marked = lines.filter((line) => /^[*\-–—•·>]\s+\S/.test(line));
    if (marked.length > 2 && new Set(marked.map((line) => line[0])).size === 1) emit("sr-visual-list", parent, `${marked.length} lines start with a typed ${quote(marked[0][0])}.`);
  }

  // Frequent short words identify a language once there is a sentence or two to read.
  const frequent = Object.entries({
    en: "the and of to is that with for this was are you your have from not be",
    es: "el los las una por para con que está esta como pero sus del más",
    fr: "le les des une est pour dans que qui sur avec vous nous pas du aux cette",
    de: "der die das und ist nicht ein eine mit für auf den von zu sie",
    it: "il di che è per una con non sono della gli alla nel questo",
    pt: "os uma para com não que você dos das em ao mais são seu",
    nl: "het een van en is dat niet met voor zijn op aan ook deze",
  }).map(([language, list]): [string, Set<string>] => [language, new Set(list.split(" "))]);
  const languageOf = (value: string, least: number) => {
    const tokens = value.toLowerCase().match(/\p{L}+/gu) ?? [];
    if (tokens.length < least) return null;
    const [[best, score], [, second]] = frequent.map(([language, list]): [string, number] => [language, tokens.filter((token) => list.has(token)).length]).sort((a, b) => b[1] - a[1]);
    return score >= 3 && score >= tokens.length * 0.12 && score >= second * 2 ? best : null;
  };
  const primary = (value?: string | null) => (value ?? "").toLowerCase().split("-")[0];
  const pageLanguage = primary(document.documentElement.lang);
  const spoken = languageOf(textElements.filter((element) => primary(element.closest<HTMLElement>("[lang]")?.lang) === pageLanguage).map((element) =>
    ownWords(element)).join(" "), 20);
  const wrongPage = window === window.top && pageLanguage && spoken && spoken !== pageLanguage;
  if (wrongPage) emit("sr-language-page", document.documentElement, `The page declares lang=${quote(pageLanguage)}, but most of its text looks like ${quote(spoken)}.`, { computed: null });

  const scripts = { ja: /[\p{Script=Hiragana}\p{Script=Katakana}]{2}/u, zh: /\p{Script=Han}{2}/u, ko: /\p{Script=Hangul}{2}/u, ar: /\p{Script=Arabic}{3}/u,
    ru: /\p{Script=Cyrillic}{3}/u, hi: /\p{Script=Devanagari}{2}/u, he: /\p{Script=Hebrew}{3}/u, th: /\p{Script=Thai}{3}/u, el: /\p{Script=Greek}{3}/u };
  const latin = /^(?:en|fr|de|es|it|pt|nl|sv|da|fi|pl)(?:-|$)/i;
  for (const element of textElements) {
    const own = ownWords(element);
    const script = (Object.keys(scripts) as (keyof typeof scripts)[]).find((key) => scripts[key].test(own));
    const declared = element.closest<HTMLElement>("[lang]")?.lang ?? "";
    if (script && latin.test(declared)) emit("sr-language-part", element, `${quote(clean(own))} inherits lang=${quote(declared)}.`);
    const passage = !script && !wrongPage ? languageOf(own, 8) : null;
    if (passage && passage !== primary(declared) && (declared || (spoken && spoken !== passage))) {
      emit("sr-language-part", element, `${quote(clean(own))} looks like ${quote(passage)}, but ${declared ? `is marked as ${quote(declared)}` : "has no language"}.`);
    }
  }
  // Right-to-left text shown left to right: with numbers or punctuation, the words come out in the wrong order.
  for (const element of textElements) {
    const own = ownWords(element);
    const letters = own.match(/\p{L}/gu) ?? [];
    const rtl = own.match(/[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}]/gu) ?? [];
    if (letters.length >= 6 && rtl.length / letters.length > 0.6 && getComputedStyle(element).direction === "ltr" && !element.closest<HTMLElement>("[dir]:not(html)")) {
      emit("sr-direction", element, `${quote(clean(own))} is right-to-left text, but it is laid out left to right, so words, numbers, and punctuation can appear and read in the wrong order.`);
    }
  }

  // Signing in: a password manager or pasting must work, and a puzzle needs another way (WCAG 3.3.8).
  const textLike = /^(?:text|email|tel|password|number|search)$/;
  const signIn = all("input").filter((element) => exposed(element) && onScreen(element) && textLike.test(element.type) && (element.type === "password"
    || /\b(?:user(?:name)?|login|e-?mail|one-time|otp|passcode|verification code)\b/i.test(`${element.name} ${element.id} ${element.autocomplete} ${element.labels?.[0]?.textContent ?? ""}`)));
  for (const element of signIn) {
    // A one-time-code field may cancel the paste and spread the digits over its boxes itself, which is fine.
    // Blocked means the paste was cancelled and no field in the form took the pasted text.
    const data = new DataTransfer();
    data.setData("text/plain", "246810");
    const fields = element.form ? [...element.form.elements].filter((field) => "value" in field) : [element];
    const values = fields.map((field) => field.value);
    const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
    element.dispatchEvent(paste);
    const took = fields.some((field, index) => field.value !== values[index]);
    fields.forEach((field, index) => { if (field.value !== values[index]) field.value = values[index]; });
    if (paste.defaultPrevented && !took) emit("sr-paste-blocked", element, `Pasting into ${quote(nameOf(element) || element.type)} is blocked, so a password manager or a copied code cannot be used.`);
    const expected = element.type === "password" ? /(?:current|new)-password/ : /\b(?:username|email|one-time-code|webauthn)\b/;
    if (element.form && !expected.test(element.getAttribute("autocomplete") ?? "")) {
      emit("sr-autocomplete-missing", element, `${quote(nameOf(element) || element.type)} has autocomplete=${quote(element.getAttribute("autocomplete") ?? "none")}, so browsers and password managers may not fill it.`);
    }
  }
  // Only a question that labels a field in a form is a test to continue, not any sentence on the page.
  const puzzle = all("label,legend").find((element) => onScreen(element) && element.closest<HTMLElement>("form")
    && element.closest("form")?.querySelector("input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])")
    && /\b(?:what is|how much is|solve|type the (?:characters|letters|text|word))\b[^?]{0,40}(?:\d+\s*[-+x×*]\s*\d+|shown|below|above|image|picture)/i.test(clean(element.textContent)));
  const otherWay = (element: HTMLElement) => onScreen(element) && /\b(?:audio|listen|another way|email me a code|send (?:me )?a code|passkey)\b/i.test(clean(element.textContent) + (element.getAttribute("aria-label") ?? ""));
  if (puzzle && ![...puzzle.closest("form")?.querySelectorAll<HTMLElement>("button,a[href],input[type=submit],input[type=button]") ?? []].some(otherWay)) {
    emit("sr-cognitive-test", puzzle, `${quote(clean(puzzle.textContent))} asks people to solve a puzzle or copy text to continue, with no other way offered.`);
  }

  if (window === window.top && /^(?:react app|vite \+ \w+|vite app|document|untitled(?: document)?|home|index|localhost\S*|new tab|create next app|title|page title|\[.*\]|.*insert title.*)$/i.test(clean(document.title))) {
    emit("sr-default-title", document.documentElement, `The page title is ${quote(clean(document.title))}.`, { computed: null });
  }

  const recorder = window.__speechRecorder;
  const statusWords = /\b(?:error|invalid|incorrect|failed|failure|unable|required|success(?:ful(?:ly)?)?|saved|saving|loading|updated?|uploaded|uploading|copied|deleted|removed|added|sent|submitted|connected|disconnected|joined|left|no results|\d+ results?|please (?:enter|try|wait))\b/i;
  const reported: HTMLElement[] = [];
  for (const element of recorder?.changes() ?? []) {
    if (reported.some((parent) => parent.contains(element))) continue;
    const value = shown(element);
    if (!value || value.length > 200 || !statusWords.test(value) || !onScreen(element)) continue;
    if (element.contains(document.activeElement) || element.closest<HTMLElement>(`${controls},${dialogs}`) || element.matches(headings)) continue;
    const region = element.closest<HTMLElement>("[aria-live]:not([aria-live=off]),[role=status],[role=alert],[role=log]")
      ?? element.querySelector<HTMLElement>("[aria-live]:not([aria-live=off]),[role=status],[role=alert],[role=log]");
    if (!region) emit("sr-silent-status", element, `${quote(value)} appeared after the action with no live region, and focus did not move to it.`);
    else if (!recorder.existed(region) && region.getAttribute("role") !== "alert") {
      emit("sr-late-live-region", region, `The live region and ${quote(value)} were added together.`);
    } else continue;
    reported.push(element);
  }
  // Checks for the screen reader topics of the team's KT sessions.
  // A placeholder disappears once someone types, so it cannot be the only visible label.
  const visuallyLabelled = (field: HTMLInputElement) => {
    const labels = [...field.labels ?? []].filter(onScreen).map((label) => shown(label)).join(" ");
    const referenced = (field.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id: string) => document.getElementById(id))
      .filter((item): item is HTMLElement => Boolean(item) && onScreen(item!)).map((item) => shown(item)).join(" ");
    // Text placed just before the field reads as its label, even when the code does not link them.
    const before = field.previousElementSibling;
    const nearby = before && onScreen(before) && !before.matches(controls) && shown(before).length <= 60 ? shown(before) : "";
    const ownText = field.parentElement ? ownWords(field.parentElement) : "";
    return squash(`${labels} ${referenced} ${nearby} ${ownText}`).length > 0;
  };
  const typed = "input:not([type=submit],[type=button],[type=reset],[type=image],[type=radio],[type=checkbox],[type=range],[type=color],[type=file]),textarea";
  for (const field of active.filter((element) => element.matches(typed) && clean(element.placeholder) && onScreen(element) && !visuallyLabelled(element))) {
    emit("sr-placeholder-label", field, `The only visible label is the placeholder ${quote(clean(field.placeholder))}, which disappears once something is typed. An icon next to the field can pass the team's rule; a persistent label is still best.`);
  }

  // Text struck through by styling alone is read as ordinary text.
  const explains = /\b(?:was|were|originally|original|old|previous(?:ly)?|before|removed|deleted|crossed out|struck|no longer|regular price|list price|instead of)\b/i;
  const struck = all("body *").filter((element) => exposed(element) && onScreen(element)
    && getComputedStyle(element).textDecorationLine.includes("line-through") && !element.closest<HTMLElement>("del,s,strike")
    && /[\p{L}\p{N}]/u.test(shown(element)))
    .filter((element) => !struckParent(element));
  function struckParent(element: HTMLElement) {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (getComputedStyle(parent).textDecorationLine.includes("line-through")) return true;
    }
    return false;
  }
  const silentStrikes = struck.filter((element) => {
    // Visually hidden words inside, or a word around it such as "was", say what the strike means.
    const hiddenWords = squash(element.textContent) !== squash(shown(element));
    const around = shown(element.parentElement ?? element);
    return !hiddenWords && !explains.test(around) && !explains.test(nameOf(element));
  });
  if (silentStrikes.length) emit("sr-strikethrough", silentStrikes, `${quote(shown(silentStrikes[0]))}${silentStrikes.length > 1 ? ` and ${silentStrikes.length - 1} more` : ""} ${silentStrikes.length > 1 ? "are" : "is"} struck through by styling only, so a screen reader reads ${silentStrikes.length > 1 ? "them" : "it"} as ordinary text.`);

  // Chat messages told apart only by side, or replies told apart only by indentation.
  const tellsWho = (element: HTMLElement) => /^[^:\n]{1,40}:\s/u.test(shown(element)) || /\b(?:replied|reply to|replying to|in reply|wrote|said)\b/i.test(shown(element))
    || element.matches("[aria-label],[aria-labelledby],[aria-level],[role=treeitem]")
    || [...element.querySelectorAll<HTMLElement>("*")].some((item) => /(?:^|[-_\s])(?:author|sender|user|username|name|byline|from|speaker)(?:$|[-_\s])/i.test(item.getAttribute("class") ?? "") && shown(item));
  const relations: { group: HTMLElement[]; sides: boolean }[] = [];
  for (const parent of all("body, body *")) {
    if (parent.children.length < 3 || parent.closest<HTMLElement>("svg,table,select,pre,code") || relations.length >= 5) continue;
    // Only blocks can be indented as replies; italic or code words inside a sentence wrap from line to line.
    const items = [...parent.children].filter((element): element is HTMLElement => element instanceof HTMLElement && onScreen(element) && exposed(element)
      && squash(shown(element)).length > 2 && !element.matches(`${controls},${headings}`) && !["fixed", "absolute", "sticky"].includes(getComputedStyle(element).position)
      && !getComputedStyle(element).display.startsWith("inline"));
    for (const group of groupBy(items, (element: HTMLElement) => element.localName).values()) {
      if (group.length < 3) continue;
      const boxes = group.map((element) => element.getBoundingClientRect());
      const stacked = boxes.slice(1).every((box, index) => box.top >= boxes[index].bottom - 2);
      const lefts = [...new Set(boxes.map((box) => Math.round(box.left / 4) * 4))];
      if (!stacked || lefts.length < 2 || lefts.length > 5 || Math.max(...lefts) - Math.min(...lefts) < 16) continue;
      const area = parent.getBoundingClientRect();
      const centred = boxes.every((box) => Math.abs((box.left + box.right) / 2 - (area.left + area.right) / 2) < 4);
      if (centred || group.every(tellsWho)) continue;
      const minLeft = Math.min(...boxes.map((box) => box.left));
      const maxRight = Math.max(...boxes.map((box) => box.right));
      const sides = boxes.every((box) => box.left - minLeft < 4 || maxRight - box.right < 4) && boxes.some((box) => box.left - minLeft >= 16 && maxRight - box.right < 4)
        && boxes.every((box) => box.width < area.width * 0.85);
      relations.push({ group, sides });
    }
  }
  for (const { group, sides } of relations) {
    emit("sr-layout-relation", group, sides
      ? `${group.length} messages are placed on two sides, which shows sighted people who wrote each one, but the text does not say who wrote them.`
      : `${group.length} items are indented by different amounts, which shows replies to sighted people, but the code does not nest them or say what each one answers.`);
  }

  // Images whose words could be real text. Logos and photos are allowed, so this is for a person to confirm.
  const textImages = all("img[alt]:not([alt=''])").filter((image) => {
    if (!exposed(image) || !onScreen(image)) return false;
    const alt = nameOf(image);
    if (/\b(?:logo|brand|icon|avatar|photo|photograph|portrait|portraits|picture of|image of|screenshot|chart|graph|map|diagram|badge|seal|rating)\b/i.test(alt)) return false;
    // A logotype is allowed to be a picture (1.4.5), and a JPEG is almost always a photograph, not drawn words:
    // the W3C demo's "toplogo.png" and its photo of a person were flagged.
    const file = (image.getAttribute("src") ?? "").split(/[?#]/)[0].split("/").pop() ?? "";
    if (/logo|brand/i.test(file) || /\.jpe?g$/i.test(file)) return false;
    // 1.4.5.a: words in a picture are fine when the same words are on the page as real text.
    if (squash(alt).length > 3 && squash(document.body.innerText).includes(squash(alt))) return false;
    // A description of a scene (a news photo) is not the text of the picture: long, or describing people and places.
    if (alt.split(/\s+/).length > 10 || /\b(?:shows?|showing|seen|wearing|stand(?:s|ing)?|sits?|sitting|holds?|holding|walking|crowds?|people|man|woman|men|women|children)\b/i.test(alt)) return false;
    // Words separated by spaces, so a file name such as "icecream.jpg" (sr-placeholder-alt) counts as one.
    const wordCount = alt.split(/\s+/).filter((word: string) => /\p{L}/u.test(word)).length;
    const holder = image.closest<HTMLElement>(`${headings},a[href],button,label,[role=button],[role=link]`);
    // The only content of a heading or a control, like a heading drawn as a picture.
    const alone = holder && !squash(shown(holder)) && all("img", holder).length === 1;
    // A link home is usually the logo.
    const href = (holder as HTMLAnchorElement | null)?.href ?? "";
    const home = holder?.matches("a[href]") && (/^(?:\/|\.\/?|#)?$/.test((holder.getAttribute("href") ?? "").trim()) || (URL.canParse(href) && new URL(href).pathname === "/"));
    return alone && wordCount >= 2 && !home;
  });
  if (textImages.length) emit("sr-image-of-text", textImages, `${textImages.length === 1 ? "An image" : `${textImages.length} images`} with the text ${quote(nameOf(textImages[0]))} may be ${textImages.length === 1 ? "a picture" : "pictures"} of words that could be real text.`);

  // Movement that goes on for more than five seconds needs a way to pause it.
  const pauses = (root: Element) => [...root.querySelectorAll<HTMLElement>(controls)].some((element) => /\b(?:pause|stop|play|resume|start)\b/i.test(`${nameOf(element)} ${element.title}`));
  const pauseNear = (element: Element) => {
    for (let item: Element | null = element, depth = 0; item && depth < 4; item = item.parentElement, depth++) if (pauses(item)) return true;
    return false;
  };
  const moving = new Set<Element>();
  for (const animation of document.getAnimations()) {
    const target = (animation.effect as KeyframeEffect | null)?.target;
    const timing = animation.effect?.getComputedTiming?.();
    if (!(target instanceof Element) || animation.playState !== "running" || !(Number(timing?.endTime ?? 0) > 5000)) continue;
    if (!onScreen(target) || !(squash(shown(target)) || target.querySelector<HTMLElement>("img,svg,video"))) continue;
    if ([...moving].some((item) => item.contains(target))) continue;
    moving.add(target);
  }
  for (const element of all("[data-bs-ride=carousel],[data-ride=carousel],[data-autoplay]:not([data-autoplay=false]):not([data-autoplay='0'])")) {
    if (onScreen(element) && ![...moving].some((item) => item.contains(element) || element.contains(item))) moving.add(element);
  }
  const unpaused = [...moving].filter((element) => !pauseNear(element));
  if (unpaused.length) emit("sr-moving-no-pause", unpaused, `${quote(shown(unpaused[0]).slice(0, 60) || "Moving content")} moves for more than five seconds, and no Pause or Stop control was found next to it.`);

  // A coloured dot or a count badge on a control must reach the screen reader too.
  const meaningful = /\b(?:unread|new|notifications?|messages?|items?|results?|alerts?|updates?|tasks?|comments?|replies|requests?|invites?|selected|applied|active|online|offline|busy|away|status|errors?|warnings?|in (?:cart|basket))\b/i;
  const described = (element: HTMLElement) => (element.getAttribute("aria-describedby") ?? "").split(/\s+/).some((id: string) => id && clean(document.getElementById(id)?.textContent));
  const indicators = [];
  for (const element of all("body *")) {
    if (!(element instanceof HTMLElement) || !onScreen(element)) continue;
    const control = element.parentElement?.closest<HTMLElement>(controls);
    if (!control || control.matches("[role=radio],[role=checkbox],[role=switch],[role=slider],[role=option],input,select,textarea") || element.closest<HTMLElement>("li:not([role])")) continue;
    if (["aria-pressed", "aria-checked", "aria-selected", "aria-current"].some((attribute) => control.hasAttribute(attribute))) continue;
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const coloured = style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.backgroundColor !== "transparent";
    const round = parseFloat(style.borderTopLeftRadius) >= box.width * 0.4 || /\b(?:badge|count|counter|pill|bubble|dot|indicator)\b/i.test(element.className);
    const ownText = clean(ownWords(element));
    const name = nameOf(control);
    if (!ownText && !element.children.length && coloured && round && box.width >= 4 && box.width <= 16 && Math.abs(box.width - box.height) <= 2) {
      if (!meaningful.test(name.replace(/\d+/g, " $& ")) && !described(control)) indicators.push({ element, control, kind: "dot" });
    } else if (/^\d{1,3}\+?$/.test(ownText) && (coloured || round) && clean(shown(control)) !== ownText) {
      const without = clean(name.replace(/\d+\+?/g, " "));
      // Hidden words often follow the number with no space ("3unread"), so digits are set apart first.
      const counted = name.includes(ownText.replace("+", "")) && meaningful.test(name.replace(/\d+/g, " $& "));
      if (!counted && !described(control) && (without.match(/\p{L}+/gu) ?? []).length <= 2) indicators.push({ element, control, kind: "count" });
    }
  }
  for (const { element, control, kind } of indicators.slice(0, 10)) {
    emit("sr-silent-indicator", control, kind === "dot"
      ? `${quote(nameOf(control) || "A control")} shows a coloured dot, but its name and state do not say what the dot means.`
      : `${quote(nameOf(control) || "A control")} shows the count ${quote(shown(element))}, but its name does not say what the number counts.`);
  }

  // A tooltip on screen must be linked to the control it describes, or a screen reader never reads it with that control.
  const referenced = new Set(all("[aria-describedby],[aria-labelledby]").flatMap((element) =>
    `${element.getAttribute("aria-describedby") ?? ""} ${element.getAttribute("aria-labelledby") ?? ""}`.split(/\s+/).filter(Boolean)));
  const loose = all("[role=tooltip]").filter((element) => onScreen(element) && squash(shown(element)) && !(element.id && referenced.has(element.id)));
  if (loose.length) emit("sr-tooltip-not-linked", loose, `The tooltip ${quote(shown(loose[0]))} is not referenced by any control's aria-describedby.`);

  // Charts drawn on a canvas or in SVG show data that a screen reader may never reach.
  const chartClass = /highcharts|recharts|apexcharts|echarts|chartjs|chart-container|c3-chart|nvd3|plotly|vega/i;
  const charts = [];
  for (const canvas of all("canvas")) {
    if (!onScreen(canvas) || canvas.offsetWidth < 100 || canvas.offsetHeight < 60) continue;
    if (!nameOf(canvas) && !squash(canvas.textContent) && !described(canvas)) charts.push({ element: canvas, why: "A canvas drawing has no name and no fallback content, so a screen reader skips it" });
  }
  for (const svg of all("svg")) {
    if (svg.parentElement?.closest<HTMLElement>("svg") || !onScreen(svg) || svg.getBoundingClientRect().width < 100) continue;
    const classes = [svg, svg.parentElement, svg.parentElement?.parentElement].map((item) => item?.getAttribute("class") ?? "").join(" ");
    if (!chartClass.test(classes)) continue;
    const area = svg.closest<HTMLElement>("figure,section,article,[role=region],[role=figure]") ?? svg.parentElement?.parentElement ?? svg;
    const hasData = area.querySelector<HTMLElement>("table,[role=table],[role=grid],.highcharts-a11y-proxy-container,.highcharts-data-table,[aria-roledescription]") || described(svg);
    if (!hasData) charts.push({ element: svg, why: nameOf(svg) ? `The chart is named ${quote(nameOf(svg))}, but its values are not available as text or a table` : "The chart has no name, and its values are not available as text or a table" });
  }
  for (const { element, why } of charts.slice(0, 10)) emit("sr-chart-data", element, `${why}.`);

  // Alternative text far longer than an image needs (1.1.1.b asks for a concise text). An image that names a link or
  // button is read with every press, so it gets a lower limit (the W3C demo's logo).
  for (const image of all("img[alt]:not([alt=''])").filter((element) => exposed(element) && onScreen(element))) {
    const alt = clean(image.getAttribute("alt") ?? "");
    const active = image.closest<HTMLElement>("a[href],button,[role=button],[role=link]");
    if (alt.length > (active ? 100 : 150)) {
      emit("sr-alt-long", image, `The alternative text is ${alt.length} characters long${active ? ", and the image names a link, so all of it is read as the link's name" : ""}: ${quote(alt)}.`, active ? { checkpoint: "1.1.1.a" } : {});
    }
  }

  // A CAPTCHA needs a short text that says what it is for, and a way to solve it without sight (1.1.1.g).
  const captchas = all("img,canvas,[role=img],iframe").filter((element) => onScreen(element)
    && /captcha|turnstile/i.test(`${element.getAttribute("src") ?? ""} ${element.id} ${element.getAttribute("class") ?? ""} ${element.getAttribute("alt") ?? ""} ${element.getAttribute("title") ?? ""}`));
  for (const element of captchas.slice(0, 3)) {
    const area = element.closest<HTMLElement>("form,fieldset,section,div") ?? document.body;
    const audio = [...area.querySelectorAll<HTMLElement>("audio,a,button,[role=button]")].some((item) => /audio|listen|hear|sound|speak/i.test(`${nameOf(item)} ${item.localName}`));
    const named = nameOf(element);
    emit("sr-captcha", element, `${named ? `A CAPTCHA named ${quote(named)}` : "A CAPTCHA with no text alternative"}${audio ? "" : ", and no way to solve it without sight (such as an audio option) was found next to it"}.`);
  }

  // Audio and video need a short text that says what they are about before they are played (1.1.1.h): a name, a
  // caption, or a heading or sentence next to them. Players often hide the element and draw their own controls,
  // so hidden media count as long as their player is on screen. Players nest the element deeply, so up to eight
  // levels around it are searched, and a titled wrapper or a heading or sentence just before it counts (not the
  // page's own h1, which names the page). The search stops at the main region, whose
  // heading names the page rather than the clip.
  for (const media of all("video,audio").filter((element) => onScreen(element) || onScreen(element.parentElement ?? element)).slice(0, 5)) {
    if (nameOf(media) || media.getAttribute("title")) continue;
    let near = "";
    for (let node: HTMLElement | null = media.parentElement, depth = 0; node && depth < 8 && !near && !node.matches("main,body,[role=main]"); node = node.parentElement, depth++) {
      const caption = node.matches("figure") ? node.querySelector<HTMLElement>("figcaption") : null;
      const heading = [...node.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,[role=heading],figcaption,p")].find((item) => !item.closest("video,audio,button,[role=toolbar],[role=slider]") && shown(item).length > 2);
      // A player's wrapper often carries the title (aria-label or title), or a heading sits just before it.
      const before = node.previousElementSibling as HTMLElement | null;
      const titled = node.getAttribute("aria-label") && !/^(?:video|audio|media)?\s*player$/i.test(node.getAttribute("aria-label")!) ? node.getAttribute("aria-label")! : node.getAttribute("title") ?? "";
      near = shown(caption ?? heading ?? document.createElement("i")) || titled || (before?.matches("h2,h3,h4,h5,h6,[role=heading]:not([aria-level='1']),p") ? shown(before) : "");
    }
    if (!near) emit("sr-media-unnamed", media, `This ${media.localName} has no name, caption, heading, or sentence next to it that says what it is about.`);
  }

  // Recorded audio needs a transcript (1.2.1.a): a link or text that offers one near the player or anywhere on
  // the page. A player on screen with neither is flagged, at most once a page.
  const transcript = all("a[href],button,[role=button],[role=link],h2,h3,h4,summary").some((item) => /\btranscripts?\b/i.test(nameOf(item) || shown(item)));
  const silentAudio = all("audio").find((element) => (onScreen(element) || onScreen(element.parentElement ?? element)) && element.getAttribute("src") !== "" && !/\b(?:alert|notification|beep)\b/i.test(element.id + " " + (element.getAttribute("class") ?? "")));
  if (silentAudio && !transcript) emit("sr-no-transcript", silentAudio, "This audio player has no transcript linked or shown on the page, so people who cannot hear it get none of its content.");

  // Instructions that point to a control by its shape or place alone (1.3.3.a), such as "press the round button"
  // or "click the link on the right", or that rely on a sound alone (1.3.3.b), such as "when you hear the beep".
  // Words such as "below" alone are left out: they usually sit next to a label or heading that says more.
  for (const element of all("p,span,div,li,label,legend,small,em,strong,td").filter((item) => onScreen(item) && [...item.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && (child as Text).data.trim()))) {
    const text = shown(element);
    if (text.length > 240) continue;
    const visual = text.match(/\b(?:click|press|tap|select|choose|use|push)\b[^.!?]{0,30}?\b(?:the )?(?:round|square|circular|triangular|star-shaped|oval)\b|\b(?:click|press|tap|select|choose|use|push)\b[^.!?]{0,40}?\b(?:(?:on|at|in) the (?:left|right|top|bottom)(?: side| corner| column)?|(?:left|right)[- ]hand side)\b/i);
    const sound = text.match(/\b(?:when|after|once|until) you hear (?:a|the) (?:beep|tone|chime|sound|bell|click)\b|\b(?:beep|tone|chime)s? (?:means|tells you|indicates)\b/i);
    // An instruction that also names the control ("the checkbox that says Show Preview", a quoted label) is fine.
    const named = /[“"'‘][^“”"'‘’]{2,40}[”"'’]|\b(?:labell?ed|named|called|says|marked|titled)\b/i.test(text);
    if ((visual && !named) || sound) {
      emit("sr-sensory-only", element, `${quote(text)} points to ${sound ? "a sound" : "a shape or position"} alone, which a ${sound ? "deaf person cannot hear" : "screen reader user cannot see"}.`, sound ? { checkpoint: "1.3.3.b" } : {});
      break;
    }
  }

  // A form field whose only visible edge is a border too faint to see (1.4.11.a): the border must reach 3:1 against
  // the background around it. Following the checkpoint, a field is skipped when it holds text (a value, or a
  // placeholder of 4.5:1), when its fill already stands out at 3:1, when it has a shadow that may draw the edge,
  // and when its border is the browser's own default, found by drawing a bare field of the same type out of
  // reach of the page's styles.
  const rgba = (value: string) => {
    const match = value.match(/rgba?\(([^)]+)\)/);
    if (!match) return null;
    const [r, g, b, a = 1] = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r, g, b, a };
  };
  type Colour = NonNullable<ReturnType<typeof rgba>>;
  const luminance = ({ r, g, b }: Colour) => [r, g, b].map((value) => { const v = value / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, v, index) => sum + v * [0.2126, 0.7152, 0.0722][index], 0);
  const ratio = (a: Colour, b: Colour) => { const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (high + 0.05) / (low + 0.05); };
  const backdrop = (element: HTMLElement): Colour | null => {
    for (let node = element.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") return null;
      const colour = rgba(style.backgroundColor);
      if (colour?.a === 1) return colour;
      if (colour && colour.a > 0) return null;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };
  const defaults = new Map<string, string>();
  const defaultBorder = (field: HTMLElement) => {
    const kind = field.localName === "textarea" ? "textarea" : (field.getAttribute("type") ?? "text").toLowerCase();
    if (!defaults.has(kind)) {
      const host = document.createElement("div");
      document.body.append(host);
      const bare = document.createElement(kind === "textarea" ? "textarea" : "input");
      if (kind !== "textarea") bare.setAttribute("type", kind);
      host.attachShadow({ mode: "open" }).append(bare);
      const style = getComputedStyle(bare);
      defaults.set(kind, `${style.borderTopStyle} ${style.borderTopColor}`);
      host.remove();
    }
    return defaults.get(kind)!;
  };
  const textual = "input:not([type]),input[type=text],input[type=email],input[type=search],input[type=tel],input[type=url],input[type=password],input[type=number],textarea";
  const faint: { element: HTMLElement; best: number }[] = [];
  for (const field of all(`${textual},input[type=checkbox],input[type=radio]`)) {
    if ((field as HTMLInputElement).disabled || !onScreen(field) || !exposed(field)) continue;
    const style = getComputedStyle(field);
    const choice = /checkbox|radio/i.test(field.getAttribute("type") ?? "");
    if (choice && style.appearance !== "none") continue;
    if (style.boxShadow !== "none" || style.backgroundImage !== "none") continue;
    const around = backdrop(field);
    const fill = rgba(style.backgroundColor);
    if (!around || !fill) continue;
    if (fill.a === 1 && ratio(fill, around) >= 3) continue;
    const inside = fill.a === 1 ? fill : around;
    if (!choice) {
      if ((field as HTMLInputElement).value) continue;
      const hint = field.getAttribute("placeholder") && rgba(getComputedStyle(field, "::placeholder").color);
      if (hint && hint.a === 1 && ratio(hint, inside) >= 4.5) continue;
    }
    const sides = (["Top", "Right", "Bottom", "Left"] as const).map((side) => ({
      width: parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)), kind: style.getPropertyValue(`border-${side.toLowerCase()}-style`), colour: style.getPropertyValue(`border-${side.toLowerCase()}-color`),
    })).filter(({ width, kind }) => width >= 1 && kind !== "none" && kind !== "hidden");
    if (!sides.length || (!choice && sides.some(({ kind, colour }) => `${kind} ${colour}` === defaultBorder(field)))) continue;
    const contrasts = sides.map(({ colour }) => rgba(colour)).filter((colour): colour is Colour => Boolean(colour && colour.a === 1)).map((colour) => ratio(colour, around));
    if (contrasts.length !== sides.length) continue;
    const best = Math.max(...contrasts);
    if (best < 3) faint.push({ element: field, best });
  }
  for (const { element, best } of faint.slice(0, 3)) {
    emit("sr-control-boundary", element, `${nameOf(element) ? quote(nameOf(element)) : "This field"} is shown only by its border, which has ${best.toFixed(2)}:1 contrast with the background around it; 3:1 is needed.`);
  }

  // Text that points to things by colour alone, such as "required fields are in blue" (1.4.1.a).
  for (const element of all("p,span,div,li,label,legend,small,em,strong").filter((item) => onScreen(item) && [...item.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && (child as Text).data.trim()))) {
    const text = shown(element);
    if (text.length > 200) continue;
    const match = text.match(/\b(?:required|mandatory|errors?|fields?|items?|links?|options?|answers?)\b[^.!?]{0,40}?\b(?:in|shown in|marked in|highlighted in|coloured|colored)\s+(?:red|blue|green|orange|purple|yellow|pink|grey|gray)\b/i);
    if (match) {
      emit("sr-colour-only", element, `${quote(text)} tells people which items are meant by their colour alone, which a screen reader does not announce.`);
      break;
    }
  }

  // Alternative text that repeats what a screen reader already says.
  for (const image of all("img[alt]:not([alt=''])").filter((element) => exposed(element) && onScreen(element))) {
    const alt = nameOf(image);
    const caption = image.closest<HTMLElement>("figure")?.querySelector<HTMLElement>("figcaption");
    if (/^(?:an? )?(?:image|picture|photo(?:graph)?|graphic|icon|screenshot) (?:of|showing|shows)\b/i.test(alt)) {
      emit("sr-alt-redundant", image, `The alternative text ${quote(alt)} starts with words the screen reader already says, because it announces images as images.`);
    } else if (caption && squash(alt).length > 3 && squash(alt) === squash(shown(caption))) {
      emit("sr-alt-redundant", image, `The alternative text ${quote(alt)} repeats the caption under the image, so it is read twice.`);
    }
  }

  // Whether text matches a picture or a frame is for a person. List the pairs so that it is quick to check.
  const inventory = [
    ...all("img,[role=img],input[type=image]").filter((element) => exposed(element) && onScreen(element)
      && element.offsetWidth >= 40 && element.offsetHeight >= 20 && (nameOf(element) || !(element.closest(controls) && nameOf(element.closest(controls)!))))
      .map((element) => ({ kind: "image", text: nameOf(element) || "(empty, so not announced)", target: window.axe.utils.getSelector(element) })),
    ...all("iframe[title]").filter((element) => exposed(element) && onScreen(element))
      .map((element) => ({ kind: "frame", text: nameOf(element), target: window.axe.utils.getSelector(element) })),
  ].slice(0, 60);
  // What other pages are compared against: the title, the main heading, and the names of links and controls.
  const site = window === window.top ? {
    title: clean(document.title),
    heading: nameOf(all("h1,[role=heading][aria-level='1']").find(exposed) ?? document.body).slice(0, 120),
    // Shared: in the header, navigation or footer that pages repeat, where 3.2.4.a expects one name for one job.
    // In-page: a link to a place on the same page, such as a skip link, which goes nowhere else.
    links: links.filter((element) => nameOf(element)).slice(0, 300).map((element) => {
      const href = destination(element);
      let inPage = false;
      try {
        const url = new URL(href, location.href);
        inPage = Boolean(url.hash) && url.origin + url.pathname + url.search === location.origin + location.pathname + location.search;
      } catch { /* not an address */ }
      return { name: nameOf(element).slice(0, 120), href, shared: Boolean(element.closest("header,nav,footer,[role=banner],[role=navigation],[role=contentinfo]")), menu: Boolean(element.closest("nav,[role=navigation]")), inPage };
    }),
    // A search field or search link, one of the ways besides the menu to find a page (2.4.5.a).
    search: Boolean(document.querySelector("input[type=search],[role=search],search")) || active.some((element) => /\bsearch\b/i.test(nameOf(element)) || /\bsearch\b/i.test(element.getAttribute("placeholder") ?? "")),
    controls: active.filter((element) => !element.matches("a[href]") && (element.id || element.dataset.testid) && nameOf(element)).slice(0, 200)
      .map((element) => ({ key: element.dataset.testid ? `data-testid=${element.dataset.testid}` : `#${element.id}`, name: nameOf(element).slice(0, 120) })),
  } : null;
  window.axe.teardown();
  return { found: findings, inventory, site };
}

// Apps keep rendering after the load event. Resolves once the DOM is quiet, or false at the limit.
export function waitForQuietDom(page: Page, { quiet = 750, limit = 8000 } = {}) {
  return page.evaluate(([quietMs, limitMs]) => new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (settled: boolean) => {
      observer.disconnect();
      clearTimeout(timer);
      clearTimeout(deadline);
      resolve(settled);
    };
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(finish, quietMs, true);
    };
    const observer = new MutationObserver(restart);
    const deadline = setTimeout(finish, limitMs, false);
    observer.observe(document, { childList: true, characterData: true, subtree: true });
    restart();
  }), [quiet, limit]);
}

export const watchStatusMessages = (page: Page) => page.addInitScript(installRecorder);
export const startStatusRecording = (page: Page) => page.evaluate(() => window.__speechRecorder?.start());

// Returns findings plus any frame that could not be inspected, so gaps stay visible.
// The site a host belongs to, such as bbc.com for www.bbc.com and bbc.co.uk for news.bbc.co.uk.
export function siteOf(host: string) {
  const parts = host.toLowerCase().replace(/\.$/, "").split(".");
  if (parts.length <= 2 || /^\d+$/.test(parts.at(-1)!)) return parts.join(".");
  const second = parts.at(-2)!;
  const short = parts.at(-1)!.length === 2 && ["co", "com", "org", "net", "gov", "ac", "edu", "ne", "or"].includes(second);
  return parts.slice(short ? -3 : -2).join(".");
}

// A frame from another site, such as an advert or an embedded video player, is that site's code, not the page's.
// Its frame element is still checked on the page (a title for 2.4.1.b), but not what is inside it.
export function thirdPartyFrame(frameUrl: string, pageUrl: string) {
  try {
    const [frame, page] = [new URL(frameUrl), new URL(pageUrl)];
    if (!/^https?:$/.test(frame.protocol)) return false;
    return siteOf(frame.hostname) !== siteOf(page.hostname);
  } catch {
    return false;
  }
}

// Adverts on the page itself: their wrappers, labels and loading messages are not part of the site's interface.
// Adverts come from another company, so a finding inside one is not the site's to fix.
export const advertSelector = '[id*="google_ads" i],[id^="div-gpt" i],[class*="dotcom-ad" i],[id*="dotcom-ad" i],[data-ad-slot],[data-google-query-id],ins.adsbygoogle,[aria-label="Advertisement" i],[class~="advert" i],[class~="advertisement" i],[id~="advert" i],[class~="ad-slot" i],[class~="ad-container" i]';

export async function scanSpeech(page: Page) {
  type Collected = ReturnType<typeof collect>;
  const findings: PageFinding[] = [];
  const skipped: string[] = [];
  const inventory: Collected["inventory"] = [];
  let site: Collected["site"] = null;
  let failed = false;
  let outside = 0;
  for (const frame of page.frames()) {
    if (frame !== page.mainFrame() && thirdPartyFrame(frame.url(), page.url())) {
      outside++;
      continue;
    }
    // An advert can also be written into a blank frame on the page's own origin (NPR's Google ad frames), so the
    // frame element is checked too.
    if (frame !== page.mainFrame() && await frame.frameElement().then((element) => element.evaluate((node: Element, selector: string) =>
      node.matches(selector) || /google_ads|aswift|safeframe|\bad[-_]?(?:frame|slot|unit)/i.test(`${node.id} ${node.getAttribute("name") ?? ""} ${node.getAttribute("title") ?? ""}`), advertSelector)).catch(() => false)) {
      outside++;
      continue;
    }
    try {
      if (!await frame.evaluate(() => Boolean(window.axe?.commons))) await frame.evaluate(axe.source);
      const { found, inventory: listed, site: own } = await frame.evaluate(collect);
      inventory.push(...listed);
      if (own) site = own;
      // A finding only on adverts, or on frame elements from another site, is about the advert, not the page.
      // A finding that also names the page's own elements is kept.
      const ads = await frame.evaluate(([list, selector]: [string[][], string]) => list.map((targets) => targets.length > 0 && targets.every((target) => {
        const element = typeof target === "string" ? document.querySelector(target) : null;
        return Boolean(element && (element.closest(selector) || (element.localName === "iframe" && !element.getAttribute("src")?.startsWith(location.origin) && /ads|doubleclick|safeframe|syndication/i.test(element.getAttribute("src") ?? ""))));
      })), [found.map((item) => (item.targets ?? []).filter((target): target is string => typeof target === "string")), advertSelector] as [string[][], string]).catch(() => found.map(() => false));
      for (const [index, { rule, result, ...finding }] of found.entries()) {
        if (ads[index]) continue;
        findings.push({ ...finding, rule, result: result ?? speechRules[rule].result, frame });
      }
    } catch (error) {
      skipped.push(messageOf(error).split("\n")[0]);
      failed ||= frame === page.mainFrame();
    }
  }
  return { findings, skipped, failed, inventory, site, outside };
}
