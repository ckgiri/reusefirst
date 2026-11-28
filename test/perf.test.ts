import { afterAll, beforeAll, expect, test } from "vitest";
import { findDuplicates } from "../src/index.js";
import { createRepo, PRICE_TS, type TestRepo } from "./helpers.js";

const FILES = 200;
const PER_FILE = 10;

/** A varied function: each one uses different globals, properties, literals and shapes. */
function generated(file: number, fn: number): string {
  const n = file * PER_FILE + fn;
  const prop = `field${n % 37}`;
  const shapes = [
    `export function compute${n}(input, options = {}) {
  const items = input.${prop}.filter((x) => x.kind === "k${n % 11}" && x.weight > ${n % 13});
  let acc = ${n % 7};
  for (const item of items) acc += item.weight * ${(n % 5) + 1};
  return options.round ? Math.round(acc) : acc / ${(n % 9) + 1};
}`,
    `export const transform${n} = (rows, map${n}) => {
  const out = new Map();
  for (const row of rows) {
    const key = String(row.${prop} ?? "none${n}");
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(map${n}(row, ${n}));
  }
  return [...out.entries()].sort((a, b) => a[0].localeCompare(b[0]));
};`,
    `export class Service${n} {
  async load${n}(id, client) {
    const res = await client.get(\`/api/v${n % 4}/${prop}/\${id}\`, { timeout: ${1000 + n} });
    if (res.status !== 200) throw new Error("load${n} failed: " + res.status);
    const body = await res.json();
    return body.data.map((d) => ({ id: d.id, ${prop}: d.${prop}, at: Date.parse(d.updatedAt) }));
  }
}`,
    `export function validate${n}(value) {
  const errors = [];
  if (typeof value.${prop} !== "string") errors.push("${prop} must be a string");
  else if (value.${prop}.length > ${n % 50 + 10}) errors.push("${prop} too long");
  if (!Array.isArray(value.tags${n % 3})) errors.push("tags missing");
  return errors.length ? { ok: false, errors } : { ok: true, value };
}`,
  ];
  return shapes[n % shapes.length]!;
}

let repo: TestRepo;

beforeAll(() => {
  repo = createRepo("reusefirst-perf-");
  repo.write("src/utils/money.ts", PRICE_TS.replace("formatPrice", "formatCurrency").replace(/\bamount\b/g, "value"));
  for (let f = 0; f < FILES; f++) {
    const fns = Array.from({ length: PER_FILE }, (_, i) => generated(f, i)).join("\n\n");
    repo.write(`src/module${Math.floor(f / 20)}/file${f}.ts`, `${fns}\n`);
  }
  repo.commit("base");
  repo.git("checkout", "-q", "-b", "feature");
  repo.write("src/cart/price.ts", PRICE_TS);
  repo.commit("feature");
}, 120_000);

afterAll(() => repo.remove());

test(`diff mode over ${FILES * PER_FILE} functions in ${FILES} files`, async () => {
  const started = performance.now();
  const report = await findDuplicates({ cwd: repo.dir });
  const ms = Math.round(performance.now() - started);
  console.log(`[perf] diff mode: ${report.stats.functions} functions, ${report.stats.files} files, ${ms} ms`);
  expect(report.stats.files).toBe(FILES + 2);
  expect(report.stats.functions).toBeGreaterThanOrEqual(FILES * PER_FILE);
  expect(report.findings.map((f) => f.existing.name)).toEqual(["formatCurrency"]);
  expect(ms).toBeLessThan(30_000); // generous: typically a few seconds
}, 60_000);

test("all mode over the same repository", async () => {
  const started = performance.now();
  const report = await findDuplicates({ cwd: repo.dir, all: true });
  const ms = Math.round(performance.now() - started);
  console.log(`[perf] all mode: ${report.stats.functions} functions, ${report.clusters.length} groups, ${ms} ms`);
  expect(report.clusters.some((c) => c.functions.some((f) => f.name === "formatCurrency"))).toBe(true);
  expect(ms).toBeLessThan(60_000);
}, 120_000);
