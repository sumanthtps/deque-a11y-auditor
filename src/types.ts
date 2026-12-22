// Shapes shared across the auditor: the checks and runs a report holds, and the screen reader interface.
// Types only: nothing here exists at run time.
import type { Page } from "playwright";
import type { z } from "zod";
import type { planSchema } from "./checkpoints.ts";

// A case file (cases/*.json) after validation, and one of its steps.
export type Plan = z.infer<typeof planSchema>;
export type Step = Plan["steps"][number];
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
  foundBy?: string[];
  confirmedBy?: string[];
  clearedBy?: string[];
  change?: string | null;
  component?: string | null;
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
  fix?: string | null;
  verify?: string | null;
  messageText?: string | null;
  messageAppeared?: boolean;
  focusStayed?: boolean;
  focusChanges?: string[];
  journeyStep?: unknown;
  ts?: string;
  // Anything a check source adds that the report shows as is.
  [extra: string]: unknown;
}

export interface SuggestedFix {
  summary: string;
  steps?: string[];
  code?: string | null;
  [extra: string]: unknown;
}

export interface Guided {
  question: string;
  answer?: "yes" | "no" | null;
  [extra: string]: unknown;
}

export interface AiReview {
  verdict?: string;
  confidence?: number;
  reason?: string;
  model?: string;
  [extra: string]: unknown;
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
  impact?: Record<string, string>;
  draft?: boolean;
  fault?: string | null;
  shareUrl?: string;
  artifactBaseUrl?: string;
  checks: Check[];
  checkpoints?: Checkpoint[];
  navigation?: unknown[];
  errors?: string[];
  review?: unknown;
  coverage?: unknown;
  vision?: unknown;
  video?: unknown;
  focusMap?: unknown;
  [extra: string]: unknown;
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
  cursorNext?(): Promise<unknown>;
  cursorItem?(): Promise<CursorItem>;
  captureDiagnostics?(): Record<string, unknown>;
}
