import { setTimeout as delay } from "node:timers/promises";
import type { Frame, FrameLocator, Locator, Page } from "playwright";
import type { Target, Timing } from "./types.ts";

// The element the focus is on, as a path through the page that survives re-renders.
export interface FocusedElement {
  tag: string;
  id: string | null;
  path: string;
  frame: Frame;
}

// The role, name and states a step expects the browser to expose (a case file's control.semantics).
export interface Semantics {
  role: Parameters<Page["getByRole"]>[0];
  name: string;
  value?: string | number;
  checked?: boolean;
  disabled?: boolean;
  pressed?: boolean;
  expanded?: boolean;
  selected?: boolean;
}

export function targetScope(page: Page, target: Target): { scope: Page | FrameLocator; selector: string } {
  if (typeof target === "string") return { scope: page, selector: target };
  return { scope: target.frames.reduce<Page | FrameLocator>((scope, frame) => scope.frameLocator(frame), page), selector: target.selector };
}

export function locate(page: Page, target: Target) {
  const { scope, selector } = targetScope(page, target);
  return scope.locator(selector);
}

export async function activeFocus(page: Page): Promise<FocusedElement | null> {
  let frame = page.mainFrame();
  while (frame) {
    const data = await frame.evaluate(() => {
      let node = document.activeElement;
      while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement;
      if (!node) return null;
      const path: (number | string)[] = [];
      for (let current: Element | null = node; current; ) {
        const parent: HTMLElement | null = current.parentElement;
        if (parent) {
          path.unshift(Array.prototype.indexOf.call(parent.children, current));
          current = parent;
        } else {
          current = (current.getRootNode() as ShadowRoot).host ?? null;
          path.unshift("root");
        }
      }
      return { tag: node.localName, id: node.id || null, path: path.join(".") };
    }).catch(() => null);
    if (!data || !["iframe", "frame"].includes(data.tag)) return data && { ...data, frame };
    let child: Frame | undefined;
    for (const candidate of frame.childFrames()) {
      const element = await candidate.frameElement().catch(() => null);
      if (!element) continue;
      try {
        if (await element.evaluate((node) => node === (node.getRootNode() as Document | ShadowRoot).activeElement)) {
          child = candidate;
          break;
        }
      } finally {
        await element.dispose();
      }
    }
    if (!child) return { ...data, frame };
    frame = child;
  }
  return null;
}

export async function hasTargetFocus(page: Page, target: Target) {
  const locator = locate(page, target);
  if (await locator.count() !== 1) return false;
  return locator.evaluate((element: HTMLElement) =>
    element.ownerDocument.hasFocus() && (element.getRootNode() as Document | ShadowRoot).activeElement === element,
  ).catch(() => false);
}

export async function stableFocus(page: Page, target: Target, { focusMs, settleMs }: Pick<Timing, "focusMs" | "settleMs">) {
  const end = Date.now() + focusMs;
  do {
    if (await hasTargetFocus(page, target)) {
      const locator = locate(page, target);
      const stable = await locator.evaluate((element: HTMLElement, quiet) => new Promise<boolean>((resolve) => {
        const doc = element.ownerDocument;
        const ownsFocus = () => doc.hasFocus() && element.isConnected && (element.getRootNode() as Document | ShadowRoot).activeElement === element;
        if (!ownsFocus()) return resolve(false);
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (ok: boolean) => {
          stop.abort();
          clearTimeout(timer);
          resolve(ok);
        };
        element.addEventListener("focusout", () => finish(false), { signal: stop.signal });
        doc.defaultView?.addEventListener("blur", () => finish(false), { signal: stop.signal });
        timer = setTimeout(() => finish(ownsFocus()), quiet);
      }), settleMs, { timeout: Math.max(1, end - Date.now()) }).catch(() => false);
      if (stable) return true;
    }
    if (Date.now() < end) await delay(35);
  } while (Date.now() < end);
  return false;
}

export async function ariaEvidence(locator: Locator, timeout: number) {
  return locator.ariaSnapshot({ timeout }).then((value) => value.slice(0, 1500)).catch(() => null);
}

export async function checkSemantics(page: Page, target: Target, { role, name, value, ...state }: Semantics) {
  const { scope, selector } = targetScope(page, target);
  const location = scope.locator(selector);
  const expected = scope.getByRole(role, { name, exact: true, ...state });
  if (await location.and(expected).count() !== 1) return false;
  if (value === undefined) return true;
  return location.evaluate((element: HTMLElement, expectedValue) => {
    const current = element.getAttribute("aria-valuetext") ?? element.getAttribute("aria-valuenow") ?? (element as HTMLInputElement).value;
    return current != null && String(current) === String(expectedValue);
  }, value);
}
