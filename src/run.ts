import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { kindRank } from "./compare.js";
import { formatReport } from "./format.js";
import { findDuplicates } from "./git.js";
import type { MatchKind, OutputFormat, Report } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `reusefirst ${VERSION} - catch new code that duplicates existing functions

Usage
  npx reusefirst [options]

Checks the functions your branch adds or changes against every function
already in the repository and suggests reusing the existing one.

Options
  --base <ref>            Branch or commit to compare against (default: main, master, origin/main, origin/master)
  --head <ref>            Default: HEAD
  --working               Include uncommitted and untracked changes
  --all                   Find duplicate groups in the whole repository instead of a diff
  --threshold <0..1>      Minimum similarity for "similar" matches (default: 0.85)
  --min-tokens <n>        Ignore functions with fewer normalised tokens (default: 30)
  --include <glob>        Only scan matching files (repeatable)
  --exclude <glob>        Skip matching files (repeatable)
  --include-new-pairs     Also report a new function that duplicates another new function
  --format <type>         terminal | markdown | json | github (default: terminal)
  --output <file>         Write the report to a file instead of stdout
  --fail-on <kind>        Exit 1 on a finding of at least: similar | renamed | exact | none (default: none)
  --cwd <dir>             Repository directory
  -h, --help              Show help
  -v, --version           Show version

Config
  reusefirst.config.json (in --cwd) takes the same keys in camelCase:
  { "base": "develop", "threshold": 0.9, "exclude": ["**/*.test.*"], "failOn": "renamed" }

Exit codes
  0  ok   1  findings at or above --fail-on   2  error`;

const FORMATS = ["terminal", "markdown", "json", "github"];
const FAIL_ON = ["similar", "renamed", "exact", "none"];

interface FileConfig {
  base?: string;
  head?: string;
  working?: boolean;
  all?: boolean;
  threshold?: number;
  minTokens?: number;
  include?: string[];
  exclude?: string[];
  includeNewPairs?: boolean;
  format?: OutputFormat;
  output?: string;
  failOn?: MatchKind | "none";
  k?: number;
  window?: number;
}

const CONFIG_TYPES: Record<keyof FileConfig, "string" | "boolean" | "number" | "array"> = {
  base: "string",
  head: "string",
  working: "boolean",
  all: "boolean",
  threshold: "number",
  minTokens: "number",
  include: "array",
  exclude: "array",
  includeNewPairs: "boolean",
  format: "string",
  output: "string",
  failOn: "string",
  k: "number",
  window: "number",
};

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Colours in terminal output. Default: when stdout is a TTY and NO_COLOR is unset. */
  color?: boolean;
  env?: Record<string, string | undefined>;
}

const defaultIO: CliIO = {
  stdout: (t) => process.stdout.write(`${t}\n`),
  stderr: (t) => process.stderr.write(`${t}\n`),
  color: process.stdout.isTTY === true && !process.env.NO_COLOR,
  env: process.env,
};

class UsageError extends Error {}

function loadConfig(cwd: string): FileConfig {
  let text: string;
  try {
    text = readFileSync(resolve(cwd, "reusefirst.config.json"), "utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return {};
    throw error;
  }
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`Invalid reusefirst.config.json: ${(error as Error).message}`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new UsageError("reusefirst.config.json must be a JSON object");
  for (const [key, value] of Object.entries(config)) {
    const type = CONFIG_TYPES[key as keyof FileConfig];
    if (!type) throw new UsageError(`Unknown key "${key}" in reusefirst.config.json`);
    const ok = type === "array" ? Array.isArray(value) && value.every((v) => typeof v === "string") : typeof value === type;
    if (!ok) throw new UsageError(`"${key}" in reusefirst.config.json must be ${type === "array" ? "an array of strings" : `a ${type}`}`);
  }
  return config as FileConfig;
}

function numberFlag(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(n)) throw new UsageError(`--${name} must be a number`);
  return n;
}

/** Exit code for a report: 1 when a finding is at or above `failOn`. */
export function exitCodeFor(report: Report, failOn: MatchKind | "none" = "none"): number {
  if (failOn === "none") return 0;
  const kinds = report.mode === "all" ? report.clusters.map((c) => c.kind) : report.findings.map((f) => f.kind);
  return kinds.some((k) => kindRank(k) >= kindRank(failOn)) ? 1 : 0;
}

/**
 * Runs the reusefirst CLI with the given arguments (without the node/script prefix).
 * Never calls process.exit; resolves to the exit code.
 */
export async function runCli(argv: string[], io: CliIO = defaultIO): Promise<number> {
  const env = io.env ?? process.env;
  try {
    let values;
    try {
      ({ values } = parseArgs({
        args: argv,
        strict: true,
        allowPositionals: false,
        options: {
          base: { type: "string" },
          head: { type: "string" },
          working: { type: "boolean" },
          all: { type: "boolean" },
          threshold: { type: "string" },
          "min-tokens": { type: "string" },
          include: { type: "string", multiple: true },
          exclude: { type: "string", multiple: true },
          "include-new-pairs": { type: "boolean" },
          format: { type: "string" },
          output: { type: "string" },
          "fail-on": { type: "string" },
          cwd: { type: "string" },
          help: { type: "boolean", short: "h" },
          version: { type: "boolean", short: "v" },
        },
      }));
    } catch (error) {
      throw new UsageError((error as Error).message);
    }
    if (values.help) {
      io.stdout(HELP);
      return 0;
    }
    if (values.version) {
      io.stdout(VERSION);
      return 0;
    }

    const cwd = resolve(values.cwd ?? process.cwd());
    const config = loadConfig(cwd);
    const format = values.format ?? config.format ?? "terminal";
    if (!FORMATS.includes(format)) throw new UsageError("--format must be terminal, markdown, json or github");
    const failOn = values["fail-on"] ?? config.failOn ?? "none";
    if (!FAIL_ON.includes(failOn)) throw new UsageError("--fail-on must be similar, renamed, exact or none");
    const threshold = numberFlag(values.threshold, "threshold") ?? config.threshold;
    if (threshold !== undefined && !(threshold > 0 && threshold <= 1)) throw new UsageError("--threshold must be above 0 and at most 1, e.g. 0.85");
    const minTokens = numberFlag(values["min-tokens"], "min-tokens") ?? config.minTokens;
    if (minTokens !== undefined && !(Number.isInteger(minTokens) && minTokens >= 1)) throw new UsageError("--min-tokens must be a whole number >= 1");
    const output = values.output ?? config.output;

    const report = await findDuplicates({
      cwd,
      base: values.base ?? config.base,
      head: values.head ?? config.head,
      working: values.working ?? config.working,
      all: values.all ?? config.all,
      threshold,
      minTokens,
      include: values.include ?? config.include,
      exclude: [...(config.exclude ?? []), ...(values.exclude ?? [])],
      includeNewPairs: values["include-new-pairs"] ?? config.includeNewPairs,
      k: config.k,
      window: config.window,
    });

    const text = formatReport(report, format as OutputFormat, { color: format === "terminal" && !output && io.color === true });
    if (output) writeFileSync(resolve(cwd, output), `${text}\n`);
    else io.stdout(text);

    // In GitHub Actions, also add the Markdown report to the job summary.
    if (format === "github" && env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${formatReport(report, "markdown")}\n`);

    return exitCodeFor(report, failOn as MatchKind | "none");
  } catch (error) {
    io.stderr(`reusefirst: ${error instanceof Error ? error.message : String(error)}`);
    if (error instanceof UsageError) io.stderr(`Run "reusefirst --help" for usage.`);
    return 2;
  }
}
