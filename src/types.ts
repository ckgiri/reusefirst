/** How close a match is: identical, identical apart from local names, or similar. */
export type MatchKind = "exact" | "renamed" | "similar";

/** What kind of function was found. */
export type FunctionKind = "function" | "arrow" | "method";

/** Output formats of `formatReport()` and the CLI. */
export type OutputFormat = "terminal" | "markdown" | "json" | "github";

/** A function in the repository. */
export interface FunctionRef {
  /** Display name: `formatPrice`, `Cart.total`, `default` */
  name: string;
  /** Path relative to the repository root, with forward slashes. */
  file: string;
  /** 1-based first line (the declaration, including `export const ... =`). */
  line: number;
  /** 1-based last line. */
  endLine: number;
  kind: FunctionKind;
  /** Number of normalised tokens (comments, whitespace, types and semicolons removed). */
  tokens: number;
}

export interface Match {
  existing: FunctionRef;
  kind: MatchKind;
  /** 0..1. `exact` and `renamed` are always 1. */
  score: number;
}

/** A new or changed function that duplicates an existing one. */
export interface Finding {
  function: FunctionRef;
  /** `new`: added by the change. `changed`: existed before and was edited. */
  status: "new" | "changed";
  /** The best match. */
  existing: FunctionRef;
  kind: MatchKind;
  score: number;
  /** e.g. Reuse `formatCurrency()` from src/utils/money.ts instead of adding `formatPrice()`. */
  suggestion: string;
  /** Other matches, best first (at most 5). */
  others: Match[];
}

/** A group of functions that duplicate each other (`--all` mode). */
export interface Cluster {
  functions: FunctionRef[];
  /** The strongest kind between two members. */
  kind: MatchKind;
  /** The best score between two members. */
  score: number;
  suggestion: string;
}

export interface Report {
  /** `diff`: functions changed by a branch. `all`: duplicate clusters in the whole repository. */
  mode: "diff" | "all";
  base?: string;
  head?: string;
  mergeBase?: string;
  threshold: number;
  minTokens: number;
  stats: {
    /** Source files scanned. */
    files: number;
    /** Functions at or above `minTokens`. */
    functions: number;
    /** New or changed functions that were checked (diff mode). */
    candidates: number;
    durationMs: number;
  };
  /** Sorted by score, best first (diff mode). */
  findings: Finding[];
  /** Sorted by score, best first (`all` mode). */
  clusters: Cluster[];
}

/** Matching options shared by `compareSources()` and `findDuplicates()`. */
export interface MatchOptions {
  /** Minimum similarity for `similar` matches, 0..1. Default 0.85 */
  threshold?: number;
  /** Ignore functions with fewer normalised tokens. Default 30 */
  minTokens?: number;
  /** Only scan files matching one of these globs (paths relative to the repository root). */
  include?: string[];
  /** Skip files matching any of these globs. */
  exclude?: string[];
  /** Also report a new function that duplicates another new function. Default false */
  includeNewPairs?: boolean;
  /** Tokens per fingerprint (k-gram size). Default 5 */
  k?: number;
  /** Winnowing window. Default 4 */
  window?: number;
  /** Where to look for the `typescript` package besides reusefirst's own dependencies. */
  cwd?: string;
}

export interface FindOptions extends MatchOptions {
  /** Repository directory. Default `process.cwd()` */
  cwd?: string;
  /** Branch or commit to compare against. Default: main, master, origin/main or origin/master */
  base?: string;
  /** Default `HEAD` */
  head?: string;
  /** Compare the working tree (including uncommitted and untracked files) with the base. */
  working?: boolean;
  /** Find duplicate clusters in the whole repository instead of checking a diff. */
  all?: boolean;
}

/** A source file for `compareSources()`. */
export interface SourceFile {
  path: string;
  content: string;
}

/** Which functions `compareSources()` checks. */
export interface CandidateFile {
  path: string;
  /** Added or changed 1-based line numbers. Omitted: every function in the file. */
  lines?: number[];
}

export interface CompareOptions extends MatchOptions {
  /**
   * Pre-change contents of changed files, under their new path. A candidate function
   * whose name exists in its file's base version is `changed`; otherwise `new`.
   */
  baseFiles?: SourceFile[];
}

/** Thrown for problems the user can fix (not a git repository, unknown base, missing typescript). */
export class ReusefirstError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReusefirstError";
  }
}
