import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runCli, type Report } from "../src/index.js";
import { captureIO, createRepo, MONEY_TS, PRICE_TS, type TestRepo } from "./helpers.js";

let repo: TestRepo;

beforeAll(() => {
  repo = createRepo();
  repo.write("src/utils/money.ts", MONEY_TS);
  repo.commit("base");
  repo.git("checkout", "-q", "-b", "feature");
  repo.write("src/cart/price.ts", PRICE_TS);
  // A near clone of parseCurrency (one extra line)
  repo.write(
    "src/cart/parse.js",
    `export function readPrice(text) {
  const cleaned = text.trim().replace(/[^0-9.-]/g, "");
  const parsed = Number.parseFloat(cleaned);
  if (Number.isNaN(parsed)) throw new Error(\`Not a price: \${text}\`);
  if (parsed < 0) throw new Error("Negative price");
  return Math.round(parsed * 100) / 100;
}
`,
  );
  repo.commit("feature");
});

afterAll(() => repo.remove());

async function run(args: string[], env: Record<string, string | undefined> = {}) {
  const cap = captureIO(env);
  const code = await runCli(["--cwd", repo.dir, ...args], cap.io);
  return { code, out: cap.out(), err: cap.err() };
}

describe("output formats", () => {
  test("terminal", async () => {
    const { code, out } = await run([]);
    expect(code).toBe(0);
    expect(out).toContain("reusefirst · main...HEAD · 2 new or changed functions checked against 4 functions · 2 possible duplicates");
    expect(out).toContain("▲ formatPrice()  src/cart/price.ts:3 · new");
    expect(out).toContain("duplicates formatCurrency()  src/utils/money.ts:1  100% renamed");
    expect(out).toContain("→ Reuse formatCurrency() from src/utils/money.ts instead of adding formatPrice().");
    expect(out).toMatch(/duplicates parseCurrency\(\)  src\/utils\/money\.ts:7  (8\d|9\d)% similar/);
    // Sorted by score: the renamed match first
    expect(out.indexOf("formatPrice()")).toBeLessThan(out.indexOf("readPrice()"));
    expect(out).not.toContain("\x1b[");
  });

  test("markdown", async () => {
    const { out } = await run(["--format", "markdown"]);
    expect(out).toContain("## reusefirst: ♻️ 2 possible duplicates");
    expect(out).toContain("| `formatPrice()` `src/cart/price.ts:3` | `formatCurrency()` `src/utils/money.ts:1` | 100% renamed |");
    expect(out).toContain("- Reuse `formatCurrency()` from src/utils/money.ts instead of adding `formatPrice()`.");
  });

  test("json", async () => {
    const { out } = await run(["--format", "json"]);
    const report = JSON.parse(out) as Report;
    expect(report.findings.map((f) => [f.function.name, f.existing.name, f.kind])).toEqual([
      ["formatPrice", "formatCurrency", "renamed"],
      ["readPrice", "parseCurrency", "similar"],
    ]);
    expect(report.threshold).toBe(0.85);
  });

  test("github annotations and GITHUB_STEP_SUMMARY", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reusefirst-summary-"));
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "# existing\n");
    try {
      const { code, out } = await run(["--format", "github"], { GITHUB_STEP_SUMMARY: summary });
      expect(code).toBe(0);
      expect(out).toContain(
        "::warning file=src/cart/price.ts,line=3,endLine=7,title=reusefirst%3A duplicates formatCurrency()::100%25 renamed match with formatCurrency() at src/utils/money.ts:1. Reuse formatCurrency() from src/utils/money.ts instead of adding formatPrice().",
      );
      expect(out).toContain("::warning file=src/cart/parse.js,line=1,");
      const md = readFileSync(summary, "utf8");
      expect(md.startsWith("# existing\n## reusefirst: ♻️ 2 possible duplicates")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--output writes a file", async () => {
    const { out } = await run(["--format", "markdown", "--output", "reusefirst.md"]);
    expect(out).toBe("");
    try {
      expect(readFileSync(join(repo.dir, "reusefirst.md"), "utf8")).toContain("possible duplicates");
    } finally {
      rmSync(join(repo.dir, "reusefirst.md"));
    }
  });

  test("--all lists groups", async () => {
    const { out } = await run(["--all"]);
    expect(out).toContain("2 duplicate groups");
    expect(out).toContain("functions share this logic");
  });
});

describe("exit codes", () => {
  test.each([
    ["similar", 1],
    ["renamed", 1],
    ["exact", 0],
    ["none", 0],
  ])("--fail-on %s exits %i", async (level, expected) => {
    expect((await run(["--fail-on", level])).code).toBe(expected);
  });

  test("--fail-on renamed ignores a similar-only result", async () => {
    expect((await run(["--fail-on", "renamed", "--exclude", "src/cart/price.ts"])).code).toBe(0);
    expect((await run(["--fail-on", "similar", "--exclude", "src/cart/price.ts"])).code).toBe(1);
  });

  test("--threshold and --min-tokens", async () => {
    const strict = JSON.parse((await run(["--format", "json", "--threshold", "0.99"])).out) as Report;
    expect(strict.findings.map((f) => f.kind)).toEqual(["renamed"]);
    const big = JSON.parse((await run(["--format", "json", "--min-tokens", "500"])).out) as Report;
    expect(big.findings).toEqual([]);
  });

  test("missing base: exit 2 with a clear message", async () => {
    const { code, err } = await run(["--base", "release"]);
    expect(code).toBe(2);
    expect(err).toContain('reusefirst: Unknown base "release"');
  });

  test("not a git repository: exit 2", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reusefirst-nogit-"));
    try {
      const cap = captureIO();
      expect(await runCli(["--cwd", dir], cap.io)).toBe(2);
      expect(cap.err()).toMatch(/is not inside a git repository/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("bad options: exit 2", async () => {
    for (const args of [["--format", "html"], ["--fail-on", "high"], ["--threshold", "85"], ["--min-tokens", "x"], ["--nope"], ["extra"]]) {
      const { code, err } = await run(args);
      expect(code, args.join(" ")).toBe(2);
      expect(err).toContain("reusefirst --help");
    }
  });

  test("--help and --version", async () => {
    expect((await run(["--help"])).out).toContain("Usage");
    const cap = captureIO();
    expect(await runCli(["--version"], cap.io)).toBe(0);
    expect(cap.out()).toMatch(/^(dev|\d+\.\d+\.\d+)$/);
  });
});

describe("config file", () => {
  const configPath = () => join(repo.dir, "reusefirst.config.json");
  afterAll(() => rmSync(configPath(), { force: true }));

  test("reusefirst.config.json sets defaults, flags win", async () => {
    writeFileSync(configPath(), JSON.stringify({ failOn: "similar", exclude: ["src/cart/parse.js"], format: "json" }));
    const fromConfig = await run([]);
    expect(fromConfig.code).toBe(1);
    expect((JSON.parse(fromConfig.out) as Report).findings.map((f) => f.function.name)).toEqual(["formatPrice"]);
    const override = await run(["--fail-on", "exact", "--format", "terminal"]);
    expect(override.code).toBe(0);
    expect(override.out).toContain("1 possible duplicate");
  });

  test("invalid config: exit 2", async () => {
    writeFileSync(configPath(), JSON.stringify({ treshold: 0.9 }));
    const typo = await run([]);
    expect(typo.code).toBe(2);
    expect(typo.err).toContain('Unknown key "treshold"');
    writeFileSync(configPath(), "{ not json");
    expect((await run([])).code).toBe(2);
    writeFileSync(configPath(), JSON.stringify({ exclude: "src/**" }));
    expect((await run([])).err).toContain("must be an array of strings");
  });
});
