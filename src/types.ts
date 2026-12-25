// Shapes shared across the auditor: the checks and runs a report holds, and the screen reader interface.
// Types only: nothing here exists at run time.
import type { Page } from "playwright";
import type { z } from "zod";
import type { planSchema } from "./checkpoints.ts";

// A case file (cases/*.json) after validation, and one of its steps.
export type Plan = z.infer<typeof planSchema>;
type StepKind = Plan["steps"][number];
type Merged<T> = (T extends unknown ? (value: T) => void : never) extends (value: infer I) => void ? I : never;
// A step of any kind (keyboard, virtual reader, capture), with every field optional, so code can test
// step.virtual or step.capture before it uses them.
export type Step = Partial<Merged<StepKind>>;
// A step target: a selector, or a selector inside nested frames.
export type Target = string | { selector: string; frames: string[] };

export type CheckResult =
  | "pass" | "fail" | "needs-review" | "advisory" | "inconclusive" | "blocked" | "waived"
  | "not-tested" | "not-applicable" | "runner-error" | "skipped" | "info";

// An axe-style rule a finding came from.
export interface RuleInfo {
  id: string;
  severity?: string | null;
  help?: string;
  helpUrl?: string;
  url?: string;
  description?: string;
  tags?: string[];
  [extra: string]: unknown;
}

// One finding or verdict in a report. Checks come from many places (journey steps, axe, speech rules,
// keyboard and focus scans, AI), so most fields are optional and only some apply to each.
export interface Check {
  id: string;
  result: CheckResult | (string & {});
  step?: number | string | null;
  key?: string | null;
  selector?: string | null;
  checkpoint?: string | null;
  rule?: RuleInfo | null;
  severity?: string | null;
  summary?: string | null;
  reason?: string | null;
  expected?: unknown;
  actual?: unknown;
  announcements?: string[];
  state?: string | null;
  states?: string[];
  computed?: unknown;
  frame?: string | null;
  sourceCode?: string | null;
  accessibleSnapshot?: string | null;
  pages?: string[];
  cases?: string[];
  count?: number;
  foundBy?: string;
  confirmedBy?: string;
  clearedBy?: string;
  change?: string | null;
  component?: string | null;
  // The element as a tester would point to it: its role, its name, and the row, column or heading it sits under.
  element?: string | null;
  pressedTarget?: string | null;
  suggestedFix?: SuggestedFix | null;
  guided?: Guided | null;
  waived?: { reason: string; owner: string | null; expires: string | null; was: string } | null;
  expiredWaiver?: { reason: string; expires: string } | null;
  aiReview?: AiReview | null;
  ai?: Record<string, unknown> | null;
  agreement?: unknown;
  issueType?: string | null;
  place?: unknown;
  status?: string | null;
  role?: string | null;
  help?: string | null;
  heard?: unknown;
  fix?: string[] | null;
  verify?: string[] | null;
  messageText?: string | string[] | null;
  messageAppeared?: boolean;
  focusStayed?: boolean;
  focusChanges?: string[];
  journeyStep?: unknown;
  ts?: string;
  // Anything a check source adds that the report shows as is.
  [extra: string]: unknown;
}

// A fix for a finding, filled in from a template with what the auditor saw (fixes.ts).
export interface SuggestedFix {
  explanation: string;
  before: string | null;
  after: string;
  language: string;
  template: string;
  // Whether the rule passed once discovery applied the fix to the page; null when it could not tell.
  verified?: boolean | null;
  [extra: string]: unknown;
}

// A person's answer to a guided yes or no check, saved on the finding (guided.ts).
export interface Guided {
  question?: string;
  answer?: string | null;
  answeredAt?: string;
  problemIf?: string;
  note?: string;
  [extra: string]: unknown;
}

// An AI second opinion on a speech check (ai-recipes.ts reviewReport).
export interface AiReview {
  model: string;
  assertions?: { text: string; conveyed: boolean | null; reason: string }[];
  announcement?: { meaningful: boolean; problems: string[]; suggestion: string };
  error?: string;
}

export interface ReaderSettings {
  fingerprint: string;
  count: number;
  entries: [string, string][];
}

export interface ReaderSetup {
  os: string;
  reader: string;
  readerVersion: string | null;
  settings: ReaderSettings | null;
}

// One run of one page or journey: the JSON report each command writes.
export interface Run {
  schemaVersion?: number;
  runId?: string;
  case?: string | null;
  role?: string | null;
  target?: string | null;
  page?: string | null;
  browser?: string | null;
  screenReader?: string | null;
  driver?: string | null;
  captureKind?: string | null;
  readerSetup?: ReaderSetup | null;
  result?: string;
  evidenceMode?: string;
  startedAt?: string;
  finishedAt?: string;
  required?: string[];
  tags?: string[];
  impact?: Partial<Record<string, string>>;
  draft?: boolean;
  fault?: string | null;
  shareUrl?: string;
  artifactBaseUrl?: string;
  checks: Check[];
  checkpoints?: Checkpoint[];
  navigation: NavStep[];
  errors: string[];
  review?: ReviewNote[];
  coverage?: string;
  vision?: VisionState;
  roles?: { name: string; signIn: string | null; target: string }[];
  captures?: { step: number; role?: string; name: string }[];
  timing?: Timing;
  baseline?: { file: string; created: boolean; compared: boolean; drifted: number };
  screenshotsRedacted?: boolean;
  video?: VideoInfo;
  videoPhases?: { at: number; name: string }[];
  focusMap?: FocusMapSegment[];
  // The keyboard pass (discover.ts): each Tab stop's words and role, and how the pass ended.
  tabStops?: string[];
  tabEnd?: string;
  // The accessibility tree compared with its saved baseline (aria-snapshot.ts).
  ariaTree?: { error?: string; file?: string; created?: boolean; updated?: boolean; changes?: string[] };
  // The press pass (interact.ts): what was pressed, opened, and blocked.
  interaction?: { controls: number; opened: number; inside: number; alike: number; untried: number; blocked: number };
  // A screen reader read-through (reading-order.ts): what it read, heard at Tab stops, and heard after presses.
  // Each item's words are kept whole, as the reader said them. placed is false when the item could not be put on
  // the page: VoiceOver gave no box for it, or NVDA's words matched nothing (NVDA gives no positions). box is its place
  // on the reading map, in the map's pixels.
  heard?: { text: string; jump: boolean; number?: number; placed?: boolean; box?: Box }[];
  // The full page with each item the reader read framed and numbered in the order it was read.
  readingMap?: ReadingMap;
  // Screenshots taken along the run (the page as loaded, what presses opened), and videos of the windows other
  // than the scan's own (the press window, the screen reader's window). Paths are from the report's folder.
  screenshots?: RunScreenshot[];
  clips?: VideoClip[];
  tabHeard?: { target: string; role?: string | null; name: string; speech: string; retried?: boolean; repeatOf?: string }[];
  pressHeard?: { target: string; label?: string; rule?: string; ref?: unknown; verdict?: string | null; outcome: string; speech: string }[];
  [extra: string]: unknown;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// Where focus was after a step, read in the page (sequence.ts readContext).
export interface StepContext {
  url: string;
  focused: boolean;
  modalOpen?: boolean;
  tag?: string;
  id?: string;
  html?: string;
  role?: string;
  visibleLabel?: string;
  accessibleName?: string;
  box?: Box;
  viewport?: { width: number; height: number; scrollX: number; scrollY: number };
  pinned?: boolean;
  rtl?: boolean;
  hidden?: boolean;
  dialog?: { name: string } | null;
  insideModal?: boolean;
  group?: { name: string } | null;
  list?: { position: number; count: number } | null;
  column?: string | null;
}

// One step of a run as the report lists it: a key press, a page visit, or an action, with its screenshots.
export interface NavStep {
  number: number;
  key: string;
  result?: string;
  startedAt?: string;
  durationMs?: number;
  before?: string | null;
  after?: string | null;
  role?: string | null;
  context?: StepContext | null;
  heard?: string[];
  videoAt?: number | null;
  screenshot?: string;
  elementScreenshot?: string;
  screenshotError?: string;
  elementError?: string;
  error?: string;
  name?: string;
  element?: string | null;
  box?: Box | null;
  mapBox?: Box;
  player?: unknown;
  vision?: unknown;
  [extra: string]: unknown;
}

// One focus map image: the page or dialog a run of steps happened in.
export interface FocusMapSegment {
  segment: number;
  url: string;
  dialog?: string | null;
  image: string;
  steps: number[];
  width: number;
  height: number;
}

// A finding from one of the page checks (speech rules, keyboard, lists, presses, AI), before
// discover.ts records it as a check in the report.
export interface Finding {
  rule: string;
  summary: string;
  targets: (string | string[])[];
  count?: number;
  foundBy?: string;
  result?: string;
  checkpoint?: string;
  html?: string | null;
  computed?: unknown;
  state?: string;
  sequence?: unknown;
  pressedTarget?: string;
  messageText?: string | null;
  heard?: unknown;
  [extra: string]: unknown;
}

// A run and the file it was read from, as the report writers take them.
export interface RunEntry {
  run: Run;
  source: string;
}

// A note for the person reading the report, such as a cookie banner that was dismissed.
export interface ReviewNote {
  id: string;
  help: string;
  count?: number;
  [extra: string]: unknown;
}

// The vision check's state in a run (vision.ts): asked for, skipped and why, or what it found.
export interface VisionState {
  enabled?: boolean;
  error?: string;
  skipped?: string;
  model?: string;
  steps?: number;
  requests?: number;
  failedRequests?: number;
  batch?: number;
  orderAgreesWithPositions?: number;
  orderDisagreesWithPositions?: number;
  durationMs?: number;
  [extra: string]: unknown;
}

// The video of a run and its captions, as finishVideo saves them on the report.
export interface VideoInfo {
  file: string;
  captionsFile: string;
  chaptersFile: string;
  lengthMs: number;
  bytes: number;
  size: { width: number; height: number };
  fps: number;
  blurred: boolean;
  captions: { start: number; end: number; text: string }[];
  chapters: { start: number; end: number; text: string }[];
  byStep: boolean;
}

// One screenshot of the run, beside the report. kind: page (as loaded), opened (after a press), reading (the reading map).
export interface RunScreenshot {
  kind: "page" | "opened" | "reading";
  label: string;
  file: string;
  width?: number;
  height?: number;
}

// A video of one more window of the run: the presses (a window of its own) or the screen reader's read-through.
export interface VideoClip {
  kind: "presses" | "reader" | "explorer";
  label: string;
  file: string;
  lengthMs: number;
  bytes: number;
  chapters: { start: number; end: number; text: string }[];
}

export interface ReadingMap {
  image: string;
  width: number;
  height: number;
  total: number;
  placed: number;
  reader: string;
  // How the items were put on the page: boxes from the reader (VoiceOver), or a match of the words (NVDA).
  placedBy: "reader-boxes" | "words";
}

export interface Checkpoint {
  id: string;
  title: string;
  result: string;
  checks: number;
}

// Step timings, in milliseconds (audit --focus-ms and so on).
export interface Timing {
  focusMs: number;
  settleMs: number;
  speechMs: number;
  statusMs: number;
  readyMs: number;
  quietMs: number;
}

export interface CursorItem {
  text: string;
  phrase: string;
  app: string;
  box: { left: number; top: number; right: number; bottom: number } | null;
}

// A screen reader the auditor drives: VoiceOver or NVDA through Guidepup or AppleScript, or the virtual reader.
export interface Reader {
  name: string;
  driver: string;
  captureKind: string;
  positions?: boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  clearSpokenPhraseLog(): Promise<void>;
  spokenPhraseLog(): Promise<string[]>;
  press(page: Page, key: string, capture?: boolean): Promise<void>;
  virtual?(command: string, page?: Page): Promise<unknown>;
  cursorNext?(page?: Page): Promise<unknown>;
  cursorItem?(): Promise<CursorItem>;
  captureDiagnostics?(): Record<string, unknown>;
  focusPage?(page: Page): Promise<void>;
}
