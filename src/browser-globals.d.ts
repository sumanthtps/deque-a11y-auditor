// What the auditor's scripts add to the page's window while they run inside the browser.
import type axeCore from "axe-core";
import type { KeyboardStop, MissedStop, SeenStop } from "./keyboard.ts";
import type { ExplorerState } from "./explorer.ts";

declare global {
  // axe-core in the page, with the internal helpers the speech and reading-order scans use.
  interface AxeInPage {
    setup(node?: Element | Document): unknown;
    teardown(): void;
    run: typeof axeCore.run;
    configure: typeof axeCore.configure;
    utils: {
      getNodeFromTree(element: Node): unknown;
      getSelector(element: Element, options?: Record<string, unknown>): string;
    };
    commons: {
      text: {
        accessibleText(element: Element, options?: Record<string, unknown>): string;
        sanitize?(text: string): string;
        visibleVirtual?(node: unknown): string;
      };
      dom: {
        isVisibleToScreenReaders(element: Element): boolean;
        isFocusable(element: Element): boolean;
        [helper: string]: unknown;
      };
      aria: {
        getRole(element: Element, options?: Record<string, unknown>): string | null;
        getRoleType(role: string | Element | null): string | null;
        [helper: string]: unknown;
      };
    };
  }

  interface SpeechRecorder {
    start(): void;
    changes(): HTMLElement[];
    reset(): void;
    clickable(element: Element): boolean;
    typed(element: Element): boolean;
    existed(region: Element): boolean;
  }

  interface GuidepupVirtualBundle {
    virtual: {
      start(options: { container: Element; displayCursor?: boolean }): Promise<void>;
      stop(): Promise<void>;
      clearSpokenPhraseLog(): Promise<void>;
      spokenPhraseLog(): Promise<string[]>;
      next(): Promise<void>;
      previous(): Promise<void>;
      [command: string]: unknown;
    };
  }

  interface Window {
    axe: AxeInPage;
    __speechRecorder: SpeechRecorder;
    // keyboard.ts: the Tab walk's helpers and the stops it has seen.
    __keyboard: {
      stops: HTMLElement[];
      look(element: HTMLElement): string;
      textOf(element: HTMLElement): string;
      stop(selector: string): Promise<KeyboardStop | SeenStop | null>;
      looks(): (string | null)[];
      missed(selector: string, keep?: boolean): MissedStop[];
    };
    __guidepupVirtual: GuidepupVirtualBundle;
    __guidepupVirtualStarted?: boolean;
    __virtualFocusMark?: Element | null;
    // interact.ts: what was visible before a press, to find what the press opened.
    __visibleList: HTMLElement[];
    __visibleBefore: WeakSet<Element>;
    __opened: HTMLElement[];
    __tipBefore: Set<HTMLElement>;
    __rowBefore: Set<HTMLElement>;
    // explorer.ts: ids for the elements an exploration has seen.
    __explorerIds?: WeakMap<Element, number>;
    __explorerNext?: number;
    __explorerElements?: Map<number, HTMLElement>;
    __explorerSnapshot(): ExplorerState;
    // Test helpers (test/verify-reading-order.ts).
    __readElements: (HTMLElement | null)[];
  }
}

export {};
