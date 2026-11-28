import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { findDuplicates, parseDiff } from "../src/index.js";
import { createRepo, MONEY_TS, PRICE_TS, type TestRepo } from "./helpers.js";

const CART_TS = `export function cartTotal(items: { price: number; quantity: number }[]): number {
  let total = 0;
  for (const item of items) {
    total += item.price * item.quantity;
  }
  return Math.round(total * 100) / 100;
}
`;

describe("findDuplicates on a real repository", () => {
  let repo: TestRepo;

  beforeAll(() => {
    repo = createRepo();
    repo.write("src/utils/money.ts", MONEY_TS);
    repo.write("src/cart.ts", CART_TS);
    // Copies in folders that are never scanned (committed on purpose)
    repo.write("node_modules/money-lib/index.js", MONEY_TS.replace(/: (number|string)/g, ""));
    repo.write("dist/money.js", MONEY_TS.replace(/: (number|string)/g, ""));
    repo.write("types/money.d.ts", "export declare function formatCurrency(value: number, currency?: string): string;\n");
    repo.write("src/utils/money.test.ts", `import { test } from "vitest";\n${MONEY_TS.replace(/formatCurrency/g, "fmt").replace(/parseCurrency/g, "prs")}`);
    repo.commit("base");

    repo.git("checkout", "-q", "-b", "feature");
    repo.write("src/cart/price.ts", PRICE_TS);
    // Edited in place: must not be reported against its own old version
    repo.write("src/cart.ts", CART_TS.replace("let total = 0;", "let total = 0;\n  if (!items.length) return 0;"));
    repo.commit("feature");
  });

  afterAll(() => repo.remove());

  test("reports the new renamed helper once, with base and head", async () => {
    const report = await findDuplicates({ cwd: repo.dir, exclude: ["**/*.test.*"] });
    expect(report.base).toBe("main");
    expect(report.head).toBe("HEAD");
    expect(report.mergeBase).toMatch(/^[0-9a-f]{40}$/);
    expect(report.stats.candidates).toBe(2); // formatPrice (new), cartTotal (changed)
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      function: { name: "formatPrice", file: "src/cart/price.ts", line: 3 },
      existing: { name: "formatCurrency", file: "src/utils/money.ts", line: 1 },
      kind: "renamed",
      score: 1,
      status: "new",
      others: [],
    });
  });

  test("node_modules, dist and .d.ts are never compared; test files are unless excluded", async () => {
    const report = await findDuplicates({ cwd: repo.dir });
    const all = report.findings.flatMap((f) => [f.existing, ...f.others.map((o) => o.existing)]).map((f) => f.file);
    expect(all.some((f) => /node_modules|dist|\.d\.ts/.test(f))).toBe(false);
    expect(all).toContain("src/utils/money.test.ts");
    expect(report.findings[0]!.others.map((o) => o.existing.name)).toEqual(["fmt"]);
  });

  test("include limits the scan", async () => {
    const report = await findDuplicates({ cwd: repo.dir, include: ["src/cart/**"] });
    expect(report.stats.files).toBe(1);
    expect(report.findings).toEqual([]);
  });

  test("--working includes uncommitted and untracked files", async () => {
    repo.write("src/draft.js", `export const toMoney = (n, cur = "USD") => {
  const x = Math.round(n * 100) / 100;
  const f = new Intl.NumberFormat("en-US", { style: "currency", currency: cur });
  return f.format(x);
};
`);
    try {
      const committed = await findDuplicates({ cwd: repo.dir, exclude: ["**/*.test.*"] });
      expect(committed.findings.map((f) => f.function.name)).toEqual(["formatPrice"]);
      const working = await findDuplicates({ cwd: repo.dir, working: true, exclude: ["**/*.test.*"] });
      expect(working.head).toBe("working tree");
      expect(working.findings.map((f) => f.function.name).sort()).toEqual(["formatPrice", "toMoney"]);
    } finally {
      rmSync(join(repo.dir, "src/draft.js"));
    }
  });

  test("--head and --base pick the range", async () => {
    const report = await findDuplicates({ cwd: repo.dir, base: "main", head: "main" });
    expect(report.stats.candidates).toBe(0);
    expect(report.findings).toEqual([]);
  });

  test("--all finds duplicate groups in the whole repository", async () => {
    const report = await findDuplicates({ cwd: repo.dir, all: true });
    expect(report.mode).toBe("all");
    const names = report.clusters.map((c) => c.functions.map((f) => f.name).sort());
    expect(names).toContainEqual(["fmt", "formatCurrency", "formatPrice"]);
    expect(names).toContainEqual(["parseCurrency", "prs"]);
  });

  test("unknown base, unknown head and not a repository are clear errors", async () => {
    await expect(findDuplicates({ cwd: repo.dir, base: "nope" })).rejects.toThrow(/Unknown base "nope".*fetch-depth: 0/);
    await expect(findDuplicates({ cwd: repo.dir, head: "nope" })).rejects.toThrow(/Unknown head "nope"/);
    const empty = mkdtempSync(join(tmpdir(), "reusefirst-nogit-"));
    try {
      await expect(findDuplicates({ cwd: empty })).rejects.toThrow(/is not inside a git repository/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("renames and branches without main", () => {
  let repo: TestRepo;
  beforeAll(() => {
    repo = createRepo();
    repo.git("checkout", "-q", "-b", "trunk");
    repo.write("lib/money.ts", MONEY_TS);
    repo.write("lib/cart.ts", CART_TS);
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "feature");
    repo.git("mv", "lib/cart.ts", "lib/basket.ts");
    repo.commit("rename");
  });
  afterAll(() => repo.remove());

  test("no main or master: asks for --base", async () => {
    await expect(findDuplicates({ cwd: repo.dir })).rejects.toThrow(/Pass --base/);
  });

  test("a renamed file is not a new duplicate of itself", async () => {
    const report = await findDuplicates({ cwd: repo.dir, base: "trunk" });
    expect(report.findings).toEqual([]);
  });
});

test("parseDiff reads added lines, new files, renames and quoted paths", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1..2 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -3,0 +4,2 @@ function x() {",
    "+one",
    "+two",
    "@@ -10 +12 @@",
    "-old",
    "+new",
    "diff --git a/new.js b/new.js",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/new.js",
    "@@ -0,0 +1 @@",
    "+x",
    "diff --git a/old name.ts b/new name.ts",
    "similarity index 90%",
    "rename from old name.ts",
    "rename to new name.ts",
    "@@ -1 +1 @@",
    "-a",
    "+b",
    "diff --git a/gone.ts b/gone.ts",
    "deleted file mode 100644",
    "--- a/gone.ts",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-x",
  ].join("\n");
  expect(parseDiff(diff)).toEqual([
    { path: "src/a.ts", status: "modified", added: [4, 5, 12] },
    { path: "new.js", status: "added", added: [1] },
    { path: "new name.ts", oldPath: "old name.ts", status: "renamed", added: [1] },
    { path: "gone.ts", status: "deleted", added: [] },
  ]);
});
