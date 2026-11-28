import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compareSources } from "./compare.js";
import { createPathFilter } from "./files.js";
import { loadTypeScript } from "./typescript.js";
import { ReusefirstError, type CandidateFile, type FindOptions, type Report, type SourceFile } from "./types.js";

function git(cwd: string, args: string[], input?: string): string {
  try {
    return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
      cwd,
      encoding: "utf8",
      input,
      maxBuffer: 1024 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") throw new ReusefirstError("git is not installed or not on PATH");
    const stderr = (error as { stderr?: string }).stderr?.toString().trim();
    throw new ReusefirstError(stderr || `git ${args.join(" ")} failed`);
  }
}

function tryGit(cwd: string, args: string[]): string | undefined {
  try {
    return git(cwd, args);
  } catch {
    return undefined;
  }
}

const BASE_CANDIDATES = ["main", "master", "origin/main", "origin/master"];

const verify = (root: string, ref: string) => !!tryGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);

function detectBase(root: string): string {
  for (const ref of BASE_CANDIDATES) if (verify(root, ref)) return ref;
  throw new ReusefirstError("Could not find main, master, origin/main or origin/master. Pass --base <branch or commit>");
}

/** Reads many blobs (`rev:path`) with one `git cat-file --batch`. Missing ones are left out. */
function readBlobs(root: string, specs: string[]): Map<string, string> {
  const result = new Map<string, string>();
  if (specs.length === 0) return result;
  let out: Buffer;
  try {
    out = execFileSync("git", ["cat-file", "--batch"], {
      cwd: root,
      input: `${specs.join("\n")}\n`,
      maxBuffer: 1024 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    throw new ReusefirstError((error as { stderr?: Buffer }).stderr?.toString().trim() || "git cat-file failed");
  }
  let pos = 0;
  for (const spec of specs) {
    const nl = out.indexOf(10, pos);
    if (nl === -1) break;
    const header = out.toString("utf8", pos, nl);
    pos = nl + 1;
    const match = / (\w+) (\d+)$/.exec(header);
    if (!match || header.endsWith(" missing") || header.endsWith(" ambiguous")) continue;
    const size = Number(match[2]);
    if (match[1] === "blob") result.set(spec, out.toString("utf8", pos, pos + size));
    pos += size + 1; // content + trailing newline
  }
  return result;
}

function unquote(path: string): string {
  if (path.startsWith('"') && path.endsWith('"')) {
    try {
      return JSON.parse(path) as string;
    } catch {
      return path.slice(1, -1);
    }
  }
  return path;
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  /** Added 1-based line numbers in the new file. */
  added: number[];
}

/** Parses `git diff --unified=0` output into files with their added line numbers. */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let inHunk = false;
  let line = 0;
  for (const raw of text.split("\n")) {
    const l = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (l.startsWith("diff --git ")) {
      const m = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(l);
      file = { path: m?.[2] ?? "", status: "modified", added: [] };
      if (m?.[1] && m[1] !== m[2]) file.oldPath = m[1];
      files.push(file);
      inHunk = false;
      continue;
    }
    if (!file) continue;
    if (l.startsWith("@@")) {
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (h) {
        line = Number(h[1]);
        inHunk = true;
      }
      continue;
    }
    if (!inHunk) {
      if (l.startsWith("new file mode")) file.status = "added";
      else if (l.startsWith("deleted file mode")) file.status = "deleted";
      else if (l.startsWith("rename from ")) {
        file.oldPath = unquote(l.slice(12));
        file.status = "renamed";
      } else if (l.startsWith("rename to ")) {
        file.path = unquote(l.slice(10));
        file.status = "renamed";
      } else if (l.startsWith("+++ ") && l !== "+++ /dev/null") file.path = unquote(l.slice(4)).replace(/^b\//, "");
      continue;
    }
    if (l.startsWith("+")) file.added.push(line++);
    else if (l.startsWith(" ")) line++;
  }
  for (const f of files) if (f.status !== "renamed") delete f.oldPath;
  return files;
}

function listFiles(root: string, rev: string | undefined): string[] {
  const out = rev
    ? git(root, ["ls-tree", "-r", "-z", "--name-only", rev])
    : git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  return [...new Set(out.split("\0").filter(Boolean))];
}

function readWorking(root: string, paths: string[]): SourceFile[] {
  const files: SourceFile[] = [];
  for (const path of paths) {
    try {
      files.push({ path, content: readFileSync(join(root, path), "utf8") });
    } catch {
      // deleted in the working tree, or not a regular file
    }
  }
  return files;
}

/**
 * Checks the functions a branch adds or changes against every function already in the
 * repository (or, with `all`, finds duplicate clusters in the whole repository).
 */
export async function findDuplicates(options: FindOptions = {}): Promise<Report> {
  const started = performance.now();
  const cwd = resolve(options.cwd ?? process.cwd());
  const root = tryGit(cwd, ["rev-parse", "--show-toplevel"])?.trim();
  if (!root) throw new ReusefirstError(`${cwd} is not inside a git repository`);
  loadTypeScript(cwd);
  const accept = createPathFilter(options.include, options.exclude);
  const match = { ...options, cwd };

  if (options.all) {
    const files = readWorking(root, listFiles(root, undefined).filter(accept));
    const report = compareSources(files, undefined, match);
    report.stats.durationMs = Math.round(performance.now() - started);
    return report;
  }

  if (options.working && options.head) throw new ReusefirstError("--working compares the working tree with the base; leave out --head");
  const base = options.base ?? detectBase(root);
  const head = options.head ?? "HEAD";
  if (!verify(root, base)) {
    throw new ReusefirstError(`Unknown base "${base}". In CI, fetch it first (actions/checkout with fetch-depth: 0), or pass --base <branch or commit>`);
  }
  if (!options.working && !verify(root, head)) throw new ReusefirstError(`Unknown head "${head}"`);
  const mergeBase = tryGit(root, ["merge-base", base, options.working ? "HEAD" : head])?.trim() || base;

  const range = options.working ? [mergeBase] : [mergeBase, head];
  const diff = parseDiff(git(root, ["diff", "--no-color", "--no-ext-diff", "-M", "--unified=0", ...range]));

  // Every file at the head (or in the working tree), filtered before reading.
  const headPaths = listFiles(root, options.working ? undefined : head).filter(accept);
  const files = options.working
    ? readWorking(root, headPaths)
    : [...readBlobs(root, headPaths.map((p) => `${head}:${p}`))].map(([spec, content]) => ({
        path: spec.slice(head.length + 1),
        content,
      }));

  const candidates: CandidateFile[] = [];
  const baseSpecs = new Map<string, string>();
  for (const f of diff) {
    if (f.status === "deleted" || !accept(f.path)) continue;
    if (f.status === "added") candidates.push({ path: f.path });
    else {
      candidates.push({ path: f.path, lines: f.added });
      baseSpecs.set(`${mergeBase}:${f.oldPath ?? f.path}`, f.path);
    }
  }
  if (options.working) {
    // Untracked files are not in `git diff`: they are entirely new.
    const tracked = new Set(diff.map((f) => f.path));
    for (const path of git(root, ["ls-files", "-z", "--others", "--exclude-standard"]).split("\0").filter(Boolean)) {
      if (accept(path) && !tracked.has(path)) candidates.push({ path });
    }
  }
  const baseFiles = [...readBlobs(root, [...baseSpecs.keys()])].map(([spec, content]) => ({ path: baseSpecs.get(spec)!, content }));

  const report = compareSources(files, candidates, { ...match, baseFiles });
  report.base = base;
  report.head = options.working ? "working tree" : head;
  report.mergeBase = mergeBase;
  report.stats.durationMs = Math.round(performance.now() - started);
  return report;
}
