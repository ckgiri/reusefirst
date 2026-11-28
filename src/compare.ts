import { extractFunctions, TokenDictionary, type ExtractedFunction } from "./extract.js";
import { createPathFilter, looksGenerated } from "./files.js";
import { sameTokens, tokenKey, tokenSimilarity, winnow } from "./similarity.js";
import { loadTypeScript } from "./typescript.js";
import {
  ReusefirstError,
  type CandidateFile,
  type Cluster,
  type CompareOptions,
  type Finding,
  type FunctionRef,
  type Match,
  type MatchKind,
  type Report,
  type SourceFile,
} from "./types.js";

export const DEFAULT_THRESHOLD = 0.85;
export const DEFAULT_MIN_TOKENS = 30;
export const DEFAULT_K = 5;
export const DEFAULT_WINDOW = 4;

/** Fingerprints shared by more functions than this are too common to tell anything apart. */
const MAX_POSTINGS = 300;
const MAX_OTHERS = 5;

const KIND_RANK: Record<MatchKind, number> = { exact: 3, renamed: 2, similar: 1 };

/** Ranks match kinds: exact 3, renamed 2, similar 1. */
export function kindRank(kind: MatchKind): number {
  return KIND_RANK[kind];
}

interface Fn extends ExtractedFunction {
  id: number;
  file: string;
  status: "new" | "changed" | "unchanged";
  candidate: boolean;
  base?: ExtractedFunction;
  fps: number[];
  rawKey: string;
  normKey: string;
}

/** Test and story files are suggested last when matches tie. */
const isTestFile = (path: string) =>
  /(^|\/)(__tests__|__mocks__|tests?|spec|e2e)\//.test(path) || /\.(test|spec|stories|story)\.[^/]+$/.test(path);

const normPath =(p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");

function ref(fn: Fn): FunctionRef {
  return { name: fn.name, file: fn.file, line: fn.line, endLine: fn.endLine, kind: fn.kind, tokens: fn.norm.length };
}

function checkOptions(options: CompareOptions) {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  const minTokens = options.minTokens ?? DEFAULT_MIN_TOKENS;
  const k = options.k ?? DEFAULT_K;
  const w = options.window ?? DEFAULT_WINDOW;
  if (!(threshold > 0 && threshold <= 1)) throw new ReusefirstError("threshold must be a number above 0 and at most 1");
  if (!Number.isInteger(minTokens) || minTokens < 1) throw new ReusefirstError("minTokens must be a whole number >= 1");
  if (!Number.isInteger(k) || k < 1) throw new ReusefirstError("k must be a whole number >= 1");
  if (!Number.isInteger(w) || w < 1) throw new ReusefirstError("window must be a whole number >= 1");
  return { threshold, minTokens, k, w };
}

/** Display name with parentheses, in backticks: `formatCurrency()` */
const call = (fn: FunctionRef) => `\`${fn.name}()\``;

function suggestion(fn: FunctionRef, status: "new" | "changed", existing: FunctionRef): string {
  const instead = status === "new" ? `instead of adding ${call(fn)}` : `instead of duplicating it in ${call(fn)}`;
  return `Reuse ${call(existing)} from ${existing.file} ${instead}.`;
}

/**
 * Compares functions in memory: no git, no file system. With `candidates`, checks the
 * functions on those lines against every other function (diff mode). Without, finds
 * clusters of duplicates among all functions (`all` mode).
 */
export function compareSources(files: SourceFile[], candidates?: CandidateFile[], options: CompareOptions = {}): Report {
  const started = performance.now();
  const { threshold, minTokens, k, w } = checkOptions(options);
  const ts = loadTypeScript(options.cwd);
  const accept = createPathFilter(options.include, options.exclude);
  const dict = new TokenDictionary();

  const baseByPath = new Map<string, Map<string, ExtractedFunction>>();
  for (const file of options.baseFiles ?? []) {
    const path = normPath(file.path);
    if (!accept(path)) continue;
    baseByPath.set(path, new Map(extractFunctions(ts, path, file.content, dict).map((f) => [f.key, f])));
  }

  const changedLines = new Map<string, Set<number> | "all">();
  for (const c of candidates ?? []) {
    const path = normPath(c.path);
    const previous = changedLines.get(path);
    if (!c.lines || previous === "all") changedLines.set(path, "all");
    else changedLines.set(path, new Set([...(previous ?? []), ...c.lines]));
  }

  const fns: Fn[] = [];
  let fileCount = 0;
  for (const file of files) {
    const path = normPath(file.path);
    if (!accept(path) || looksGenerated(file.content)) continue;
    fileCount++;
    const lines = changedLines.get(path);
    for (const f of extractFunctions(ts, path, file.content, dict)) {
      if (f.norm.length < minTokens) continue;
      let candidate = false;
      if (lines === "all") candidate = true;
      else if (lines) {
        for (let l = f.line; l <= f.endLine && !candidate; l++) candidate = lines.has(l);
      }
      const base = candidate ? baseByPath.get(path)?.get(f.key) : undefined;
      // Only comments, whitespace or types changed: not a candidate.
      if (base && sameTokens(base.raw, f.raw)) candidate = false;
      fns.push({
        ...f,
        id: fns.length,
        file: path,
        candidate,
        status: !candidate ? "unchanged" : base ? "changed" : "new",
        base: candidate ? base : undefined,
        fps: winnow(f.abs, k, w),
        rawKey: tokenKey(f.raw),
        normKey: tokenKey(f.norm),
      });
    }
  }

  // Inverted indexes: fingerprint -> functions, and exact / renamed keys -> functions.
  const index = new Map<number, number[]>();
  const byRaw = new Map<string, number[]>();
  const byNorm = new Map<string, number[]>();
  const add = <K>(map: Map<K, number[]>, key: K, id: number) => {
    const list = map.get(key);
    if (list) list.push(id);
    else map.set(key, [id]);
  };
  for (const fn of fns) {
    for (const h of fn.fps) add(index, h, fn.id);
    add(byRaw, fn.rawKey, fn.id);
    add(byNorm, fn.normKey, fn.id);
  }

  const nested = (a: Fn, b: Fn) => a.file === b.file && ((a.start <= b.start && b.end <= a.end) || (b.start <= a.start && a.end <= b.end));
  const prefilter = threshold / 2;

  const matchesOf = (c: Fn, allow: (t: Fn) => boolean): Match[] => {
    const shared = new Map<number, number>();
    for (const h of c.fps) {
      const list = index.get(h)!;
      if (list.length > MAX_POSTINGS) continue;
      for (const id of list) if (id !== c.id) shared.set(id, (shared.get(id) ?? 0) + 1);
    }
    const sure = new Set<number>([...byRaw.get(c.rawKey)!, ...byNorm.get(c.normKey)!]);
    const ids = new Set([...shared.keys(), ...sure]);
    const out: Match[] = [];
    for (const id of ids) {
      if (id === c.id) continue;
      const t = fns[id]!;
      if (nested(c, t) || !allow(t)) continue;
      let kind: MatchKind;
      let score: number;
      if (t.rawKey === c.rawKey) [kind, score] = ["exact", 1];
      else if (t.normKey === c.normKey) [kind, score] = ["renamed", 1];
      else {
        const n = Math.min(c.norm.length, t.norm.length);
        const m = Math.max(c.norm.length, t.norm.length);
        if ((2 * n) / (n + m) < threshold) continue;
        if ((shared.get(id) ?? 0) / Math.max(1, Math.min(c.fps.length, t.fps.length)) < prefilter) continue;
        score = tokenSimilarity(c.norm, t.norm, c.fps, t.fps);
        if (score < threshold) continue;
        kind = "similar";
      }
      // A changed function that already duplicated this one before the change: not introduced here.
      if (c.base && preexisting(c.base, t, threshold)) continue;
      out.push({ existing: ref(t), kind, score: Math.round(score * 1000) / 1000 });
    }
    return out.sort(
      (a, b) =>
        KIND_RANK[b.kind] - KIND_RANK[a.kind] ||
        b.score - a.score ||
        Number(isTestFile(a.existing.file)) - Number(isTestFile(b.existing.file)) ||
        a.existing.file.localeCompare(b.existing.file) ||
        a.existing.line - b.existing.line,
    );
  };

  const findings: Finding[] = [];
  const clusters: Cluster[] = [];
  const all = candidates === undefined;
  const checked = all ? fns : fns.filter((f) => f.candidate);

  if (!all) {
    for (const c of checked) {
      const matches = matchesOf(c, (t) => {
        if (t.status === "new" && !options.includeNewPairs) return false;
        // Report a pair of two new (or two changed) functions once.
        if (t.candidate && t.status === c.status && t.id > c.id) return false;
        return true;
      });
      const best = matches[0];
      if (!best) continue;
      const fn = ref(c);
      const status = c.status === "changed" ? "changed" : "new";
      findings.push({
        function: fn,
        status,
        existing: best.existing,
        kind: best.kind,
        score: best.score,
        suggestion: suggestion(fn, status, best.existing),
        others: matches.slice(1, 1 + MAX_OTHERS),
      });
    }
    findings.sort(
      (a, b) =>
        b.score - a.score ||
        KIND_RANK[b.kind] - KIND_RANK[a.kind] ||
        a.function.file.localeCompare(b.function.file) ||
        a.function.line - b.function.line,
    );
  } else {
    // Union-find over every duplicate pair.
    const parent = fns.map((f) => f.id);
    const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
    const best = new Map<number, { kind: MatchKind; score: number }>();
    const keyOf = (f: FunctionRef) => `${f.file}:${f.line}:${f.name}`;
    const idByKey = new Map(fns.map((f) => [keyOf(ref(f)), f.id]));
    const edges: Array<[number, number, MatchKind, number]> = [];
    for (const c of fns) {
      for (const m of matchesOf(c, (t) => t.id > c.id)) {
        const t = idByKey.get(keyOf(m.existing))!;
        edges.push([c.id, t, m.kind, m.score]);
        parent[find(c.id)] = find(t);
      }
    }
    for (const [a, , kind, score] of edges) {
      const root = find(a);
      const prev = best.get(root);
      if (!prev || KIND_RANK[kind] > KIND_RANK[prev.kind] || (kind === prev.kind && score > prev.score)) best.set(root, { kind, score });
    }
    const groups = new Map<number, Fn[]>();
    for (const f of fns) {
      const root = find(f.id);
      if (!best.has(root)) continue;
      const list = groups.get(root);
      if (list) list.push(f);
      else groups.set(root, [f]);
    }
    for (const [root, members] of groups) {
      const refs = members.map(ref).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
      const { kind, score } = best.get(root)!;
      const keep = refs[0]!;
      clusters.push({
        functions: refs,
        kind,
        score,
        suggestion: `${refs.length} functions share this logic. Keep one, e.g. ${call(keep)} in ${keep.file}, and reuse it.`,
      });
    }
    clusters.sort((a, b) => b.score - a.score || KIND_RANK[b.kind] - KIND_RANK[a.kind] || b.functions.length - a.functions.length);
  }

  return {
    mode: all ? "all" : "diff",
    threshold,
    minTokens,
    stats: {
      files: fileCount,
      functions: fns.length,
      candidates: all ? fns.length : checked.length,
      durationMs: Math.round(performance.now() - started),
    },
    findings,
    clusters,
  };
}

function preexisting(base: ExtractedFunction, t: Fn, threshold: number): boolean {
  if (sameTokens(base.raw, t.raw) || sameTokens(base.norm, t.norm)) return true;
  return tokenSimilarity(base.norm, t.norm) >= threshold;
}
