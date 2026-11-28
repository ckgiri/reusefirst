import { describe, expect, test } from "vitest";
import { compareSources, type SourceFile } from "../src/index.js";
import { MONEY_TS, PRICE_TS } from "./helpers.js";

const money: SourceFile = { path: "src/utils/money.ts", content: MONEY_TS };

/** Checks every function in `added` (a new file) against `existing`. */
function check(existing: SourceFile[], added: SourceFile, options = {}) {
  return compareSources([...existing, added], [{ path: added.path }], options);
}

describe("clones", () => {
  test("renamed clone: formatPrice(amount) duplicates formatCurrency(value)", () => {
    const report = check([money], { path: "src/cart/price.ts", content: PRICE_TS });
    expect(report.findings).toHaveLength(1);
    const [f] = report.findings;
    expect(f).toMatchObject({
      function: { name: "formatPrice", file: "src/cart/price.ts", line: 3, endLine: 7, kind: "function" },
      existing: { name: "formatCurrency", file: "src/utils/money.ts", line: 1, endLine: 5 },
      status: "new",
      kind: "renamed",
      score: 1,
    });
    expect(f!.suggestion).toBe("Reuse `formatCurrency()` from src/utils/money.ts instead of adding `formatPrice()`.");
  });

  test("exact copy with comments and different formatting", () => {
    const copy = `/** Formats money */
export function formatCurrency(value: number, currency: string = "USD"): string {
  // round to cents
  const rounded: number = Math.round(value * 100) / 100


  const formatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
  })
  return formatter.format(rounded)
}
`;
    const [f] = check([money], { path: "src/other.ts", content: copy }).findings;
    expect(f?.kind).toBe("exact");
    expect(f?.score).toBe(1);
  });

  test("near clone with one extra line is similar, above the threshold", () => {
    const near = `export function formatPrice(amount: number, code: string = "USD"): string {
  if (!Number.isFinite(amount)) return "";
  const r = Math.round(amount * 100) / 100;
  const f = new Intl.NumberFormat("en-US", { style: "currency", currency: code });
  return f.format(r);
}
`;
    const [f] = check([money], { path: "src/price.ts", content: near }).findings;
    expect(f?.kind).toBe("similar");
    expect(f!.score).toBeGreaterThanOrEqual(0.85);
    expect(f!.score).toBeLessThan(1);
    expect(f!.existing.name).toBe("formatCurrency");
  });

  test("near clone with a different literal is similar", () => {
    const near = PRICE_TS.replace('"en-US"', '"de-DE"');
    const [f] = check([money], { path: "src/price.ts", content: near }).findings;
    expect(f?.kind).toBe("similar");
    expect(f!.score).toBeGreaterThan(0.95);
  });

  test("JS copy of a TS helper (types removed) matches", () => {
    const js = `export function formatCurrency(value, currency = "USD") {
  const rounded = Math.round(value * 100) / 100;
  const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency });
  return formatter.format(rounded);
}
`;
    const [f] = check([money], { path: "web/format.js", content: js }).findings;
    expect(f?.kind).toBe("exact");

    const renamedJs = `module.exports.toMoney = function (n, cur = "USD") {
  const x = Math.round(n * 100) / 100;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: cur }).format(x);
};
`;
    const report = check([money], { path: "web/money.cjs", content: renamedJs });
    // Inlining the formatter changes the shape a little: still a near clone.
    expect(report.findings[0]?.function.name).toBe("toMoney");
    expect(report.findings[0]?.existing.name).toBe("formatCurrency");
  });

  test("an arrow function with an expression body matches a function with a return", () => {
    const arrow = `export const parsePrice = (text: string): number => normalise(Number.parseFloat(text.replace(/[^0-9.-]/g, "")), text, { strict: true, fallback: 0 });`;
    const fn = `export function readPrice(raw) {
  return normalise(Number.parseFloat(raw.replace(/[^0-9.-]/g, "")), raw, { strict: true, fallback: 0 });
}`;
    const [f] = check([{ path: "a.ts", content: arrow }], { path: "b.js", content: fn }, { minTokens: 10 }).findings;
    expect(f?.kind).toBe("renamed");
  });

  test("TS-only syntax is ignored: as, !, generics, access modifiers, optional params", () => {
    const ts = `export function pick<T extends object>(items: T[], key?: keyof T): T[] {
  const out = [] as T[];
  for (const item of items!) {
    if ((item as any)[key as string] !== undefined) out.push(item satisfies T);
  }
  return out.filter(Boolean) as T[];
}`;
    const js = `export function pick(items, key) {
  const out = [];
  for (const item of items) {
    if (item[key] !== undefined) out.push(item);
  }
  return out.filter(Boolean);
}`;
    const [f] = check([{ path: "a.ts", content: ts }], { path: "b.js", content: js }, { minTokens: 10 }).findings;
    expect(f?.kind).toBe("exact");
  });
});

describe("not reported", () => {
  test("different functions with a similar shape stay below the threshold", () => {
    const totals = `export function totalPrice(items) {
  let total = 0;
  for (const item of items) {
    total += item.price * item.quantity;
  }
  return Math.round(total * 100) / 100;
}`;
    const maxes = `export function highestDiscount(lines) {
  let best = 0;
  for (const line of lines) {
    if (line.discount > best) best = line.discount;
  }
  return best;
}`;
    const report = check([{ path: "a.js", content: totals }], { path: "b.js", content: maxes }, { minTokens: 10 });
    expect(report.findings).toEqual([]);
  });

  test("tiny functions (getters, one-liners) are ignored via minTokens", () => {
    const a = `export const getId = (user) => user.id;
export class User { get name() { return this.first + " " + this.last; } }`;
    const b = `export const userId = (u) => u.id;
export class Account { get name() { return this.first + " " + this.last; } }`;
    expect(check([{ path: "a.js", content: a }], { path: "b.js", content: b }).findings).toEqual([]);
    // With a low minTokens they are found.
    expect(check([{ path: "a.js", content: a }], { path: "b.js", content: b }, { minTokens: 3 }).findings.length).toBe(2);
  });

  test("a function is never matched with itself or with the function it is nested in", () => {
    const content = `export function outer(list) {
  const inner = (items) => {
    const result = [];
    for (const item of items) if (item && item.active && item.visible) result.push(item.id);
    return result;
  };
  return inner(list);
}`;
    const report = compareSources([{ path: "a.js", content }], [{ path: "a.js" }], { minTokens: 5 });
    expect(report.findings).toEqual([]);
  });

  test("two new functions duplicating each other: ignored unless includeNewPairs", () => {
    const a: SourceFile = { path: "src/a.ts", content: MONEY_TS };
    const b: SourceFile = { path: "src/b.ts", content: PRICE_TS };
    const candidates = [{ path: a.path }, { path: b.path }];
    expect(compareSources([a, b], candidates).findings).toEqual([]);
    const report = compareSources([a, b], candidates, { includeNewPairs: true });
    expect(report.findings).toHaveLength(1); // the pair is reported once
    expect(report.findings[0]?.kind).toBe("renamed");
  });

  test("a function edited in place is not reported against its old version", () => {
    const edited = MONEY_TS.replace("Math.round(value * 100) / 100;", "Math.round(value * 100) / 100 + 0;");
    const report = compareSources([{ path: money.path, content: edited }], [{ path: money.path, lines: [2] }], {
      baseFiles: [money],
    });
    expect(report.stats.candidates).toBe(1);
    expect(report.findings).toEqual([]);
  });

  test("editing one of two existing duplicates does not report the old duplication", () => {
    const old: SourceFile = { path: "src/price.ts", content: PRICE_TS };
    const edited: SourceFile = { path: "src/price.ts", content: PRICE_TS.replace("return f.format(r);", "return f.format(r).trim();") };
    const report = compareSources([money, edited], [{ path: edited.path, lines: [6] }], { baseFiles: [old] });
    expect(report.findings).toEqual([]);
  });

  test("a changed function that becomes a duplicate is reported as changed", () => {
    const before: SourceFile = {
      path: "src/price.ts",
      content: `export function formatPrice(amount) {\n  return amount.toFixed(2) + " " + "USD" + " " + String(amount > 0 ? "credit" : "debit");\n}\n`,
    };
    const after: SourceFile = { path: "src/price.ts", content: PRICE_TS.replace(/: (number|string)/g, "") };
    const report = compareSources([money, after], [{ path: after.path, lines: [3, 4, 5, 6] }], { baseFiles: [before] });
    expect(report.findings[0]).toMatchObject({ status: "changed", kind: "renamed" });
    expect(report.findings[0]?.suggestion).toBe(
      "Reuse `formatCurrency()` from src/utils/money.ts instead of duplicating it in `formatPrice()`.",
    );
  });

  test("only comments changed: not a candidate", () => {
    const edited = MONEY_TS.replace("const rounded", "// cents\n  const rounded");
    const report = compareSources([{ path: money.path, content: edited }], [{ path: money.path, lines: [2] }], { baseFiles: [money] });
    expect(report.stats.candidates).toBe(0);
  });
});

describe("files", () => {
  test("node_modules, dist, build, coverage, .next, minified and .d.ts files are skipped", () => {
    const paths = [
      "node_modules/lib/index.js",
      "packages/x/node_modules/lib/money.ts",
      "dist/money.js",
      "build/money.js",
      "coverage/money.js",
      ".next/server/money.js",
      "public/vendor.min.js",
      "types/money.d.ts",
    ];
    const files = paths.map((path) => ({ path, content: MONEY_TS }));
    const report = check(files, { path: "src/price.ts", content: PRICE_TS });
    expect(report.stats.files).toBe(1);
    expect(report.findings).toEqual([]);
  });

  test("minified content is skipped even without .min in the name", () => {
    const minified = `${MONEY_TS.replace(/\n\s*/g, " ")}${";var a=1".repeat(400)}`;
    expect(check([{ path: "public/app.js", content: minified }], { path: "src/price.ts", content: PRICE_TS }).findings).toEqual([]);
  });

  test("exclude and include globs", () => {
    const testFile: SourceFile = { path: "src/utils/money.test.ts", content: MONEY_TS };
    expect(check([testFile], { path: "src/price.ts", content: PRICE_TS }).findings).toHaveLength(1);
    expect(check([testFile], { path: "src/price.ts", content: PRICE_TS }, { exclude: ["**/*.test.*"] }).findings).toEqual([]);
    expect(check([testFile], { path: "src/price.ts", content: PRICE_TS }, { exclude: ["*.test.ts"] }).findings).toEqual([]);
    expect(check([money], { path: "src/price.ts", content: PRICE_TS }, { include: ["lib/**"] }).stats.files).toBe(0);
    expect(check([money], { path: "src/price.ts", content: PRICE_TS }, { include: ["src/**"] }).findings).toHaveLength(1);
  });
});

describe("extraction", () => {
  const body = (v: string) => `{
    const list = ${v}.filter((x) => x.active && !x.deleted);
    const ids = list.map((x) => x.id).sort();
    return ids.length > 0 ? ids.join(",") : "none";
  }`;
  const source = `import React from "react";
export function activeIds(users) ${body("users")}
export const activeIdsArrow = (people) => ${body("people")};
export default function (members) ${body("members")}
export class Team {
  constructor(members) { this.members = members; }
  activeIds(team) ${body("team")}
  static activeStatic(team) ${body("team")}
  handler = (team) => ${body("team")};
  get label() { return "team"; }
}
export const api = {
  activeIds(rows) ${body("rows")},
  viaProperty: function (rows) ${body("rows")},
};
module.exports.legacy = function (rows) ${body("rows")};
export function Badge({ user }) {
  const label = user.name.trim().toUpperCase();
  return <span className="badge" title={label}>{label} ({user.id})</span>;
}
`;

  test.each(["tsx", "jsx"])("named functions in a .%s file", (ext) => {
    const report = compareSources([{ path: `src/a.${ext}`, content: source }], undefined, { minTokens: 10 });
    const names = report.clusters.flatMap((c) => c.functions.map((f) => `${f.name}:${f.kind}:${f.line}`)).sort();
    expect(names).toEqual(
      [
        "activeIds:function:2",
        "activeIdsArrow:arrow:7",
        "default:function:12",
        "Team.activeIds:method:19",
        "Team.activeStatic:method:24",
        "Team.handler:method:29",
        "api.activeIds:method:37",
        "api.viaProperty:function:42",
        "legacy:function:48",
      ].sort(),
    );
    expect(report.clusters).toHaveLength(1);
    // Team.activeIds and Team.activeStatic use the same parameter name: the strongest pair is exact.
    expect(report.clusters[0]!.kind).toBe("exact");
  });

  test("JSX components are compared too", () => {
    const a = `export function Badge({ user }) {
  const label = user.name.trim().toUpperCase();
  return <span className="badge" title={label}>{label} ({user.id})</span>;
}`;
    const b = `export const UserBadge = ({ user }) => {
  const text = user.name.trim().toUpperCase();
  return <span className="badge" title={text}>{text} ({user.id})</span>;
};`;
    const report = check([{ path: "a.jsx", content: a }], { path: "b.tsx", content: b }, { minTokens: 10 });
    expect(report.findings[0]).toMatchObject({ kind: "renamed", function: { name: "UserBadge" }, existing: { name: "Badge" } });
  });

  test("handles .mjs, .cjs, .mts and .cts", () => {
    for (const ext of ["mjs", "cjs", "mts", "cts"]) {
      const report = check([money], { path: `src/price.${ext}`, content: PRICE_TS.replace(/: (number|string)/g, "") });
      expect(report.findings[0]?.kind, ext).toBe("renamed");
    }
  });

  test("files that do not parse cleanly do not throw", () => {
    const broken = `export function broken(a {\n  return a +;\n`;
    expect(() => check([money, { path: "x.ts", content: broken }], { path: "src/price.ts", content: PRICE_TS })).not.toThrow();
  });
});

describe("all mode", () => {
  test("groups duplicates across the repository", () => {
    const files: SourceFile[] = [
      money,
      { path: "src/a.ts", content: PRICE_TS },
      { path: "src/b.js", content: PRICE_TS.replace(/: (number|string)/g, "").replace("formatPrice", "toPrice") },
      { path: "src/c.ts", content: "export const one = 1;\n" },
    ];
    const report = compareSources(files);
    expect(report.mode).toBe("all");
    expect(report.clusters).toHaveLength(1);
    expect(report.clusters[0]!.functions.map((f) => f.name)).toEqual(["formatPrice", "toPrice", "formatCurrency"]);
    // toPrice is formatPrice without types (exact); formatCurrency is the renamed one.
    expect(report.clusters[0]!.kind).toBe("exact");
    expect(report.clusters[0]!.suggestion).toBe("3 functions share this logic. Keep one, e.g. `formatPrice()` in src/a.ts, and reuse it.");
  });
});

describe("options", () => {
  test("validates threshold and minTokens", () => {
    expect(() => compareSources([], [], { threshold: 0 })).toThrow(/threshold/);
    expect(() => compareSources([], [], { threshold: 1.5 })).toThrow(/threshold/);
    expect(() => compareSources([], [], { minTokens: 0 })).toThrow(/minTokens/);
  });

  test("a stricter threshold drops near clones", () => {
    const near = PRICE_TS.replace("return f.format(r);", "const out = f.format(r);\n  return out.trim();");
    expect(check([money], { path: "src/p.ts", content: near }).findings[0]?.kind).toBe("similar");
    expect(check([money], { path: "src/p.ts", content: near }, { threshold: 0.99 }).findings).toEqual([]);
  });
});
