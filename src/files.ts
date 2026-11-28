/** Extensions reusefirst parses. */
export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

/** Folders that are never scanned. */
const SKIPPED_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".next", ".git"]);

const MAX_FILE_BYTES = 1024 * 1024;

/** Converts a glob (`**`, `*`, `?`, `{a,b}`) to a RegExp over forward-slash paths. */
export function globToRegExp(glob: string): RegExp {
  let pattern = glob.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (pattern.endsWith("/")) pattern += "**";
  // A pattern without a slash matches the file name in any folder, like .gitignore.
  if (!pattern.includes("/")) pattern = `**/${pattern}`;
  let re = "";
  let inGroup = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        i++;
        if (pattern[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      inGroup = true;
      re += "(?:";
    } else if (c === "}" && inGroup) {
      inGroup = false;
      re += ")";
    } else if (c === "," && inGroup) re += "|";
    else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export interface PathFilter {
  (path: string): boolean;
}

/** True for a JS/TS source file that is not in a skipped folder, a `.d.ts` file or minified by name. */
export function isSourcePath(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  const lower = p.toLowerCase();
  if (!SOURCE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return false;
  if (/\.d\.[cm]?ts$/.test(lower)) return false;
  if (/[.-]min\.[cm]?js$/.test(lower) || /\.bundle\.[cm]?js$/.test(lower)) return false;
  return !p.split("/").slice(0, -1).some((dir) => SKIPPED_DIRS.has(dir));
}

export function createPathFilter(include: string[] = [], exclude: string[] = []): PathFilter {
  const inc = include.filter(Boolean).map(globToRegExp);
  const exc = exclude.filter(Boolean).map(globToRegExp);
  return (path) => {
    const p = path.replace(/\\/g, "/");
    if (!isSourcePath(p)) return false;
    if (inc.length && !inc.some((re) => re.test(p))) return false;
    return !exc.some((re) => re.test(p));
  };
}

/** Large or minified content (long lines) is not worth parsing. */
export function looksGenerated(content: string): boolean {
  if (content.length > MAX_FILE_BYTES) return true;
  if (content.length < 2000) return false;
  const lines = content.split("\n");
  const long = lines.filter((l) => l.length > 500).length;
  return content.length / lines.length > 200 || long > lines.length / 2;
}
