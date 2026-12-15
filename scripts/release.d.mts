export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
}

export type BumpKind = 'patch' | 'minor' | 'major';
export type CommitBump = 'none' | 'patch' | 'minor';

export interface CommitEntry {
  hash: string;
  subject: string;
}

export function parseVersion(raw: string): ParsedVersion;
export function compareVersions(a: string, b: string): -1 | 0 | 1;
export function classifyCommit(subject: string): CommitBump;
export function suggestBump(subjects: string[]): 'patch' | 'minor' | null;
export function applyBump(version: string, bump: BumpKind): string;
export function resolveTargetVersion(options: {
  currentVersion: string;
  subjects: string[];
  override?: string;
}): { version: string; bump: string; reason: string };
export function formatReleaseNotes(commits: CommitEntry[]): string;

export interface LintReport {
  summary?: { errors?: number; warnings?: number };
  warnings?: Array<{ code?: string }>;
}

export function lintBudgetProblem(report: LintReport): string | null;
