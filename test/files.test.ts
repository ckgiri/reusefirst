import { expect, test } from "vitest";
import { globToRegExp, isSourcePath } from "../src/index.js";

test.each([
  ["src/**", "src/a.ts", true],
  ["src/**", "src/deep/a.ts", true],
  ["src/**", "lib/a.ts", false],
  ["**/*.test.*", "src/a.test.ts", true],
  ["**/*.test.*", "a.test.js", true],
  ["*.test.ts", "src/deep/a.test.ts", true],
  ["*.test.ts", "src/a.ts", false],
  ["packages/*/src/**", "packages/web/src/x.tsx", true],
  ["packages/*/src/**", "packages/web/lib/x.tsx", false],
  ["src/**/*.{ts,tsx}", "src/a/b.tsx", true],
  ["src/**/*.{ts,tsx}", "src/a/b.js", false],
  ["./generated/", "generated/api.ts", true],
  ["src/?.ts", "src/a.ts", true],
])("%s matches %s: %s", (glob, path, expected) => {
  expect(globToRegExp(glob).test(path)).toBe(expected);
});

test("isSourcePath", () => {
  for (const p of ["a.ts", "a.tsx", "a.js", "a.jsx", "a.mjs", "a.cjs", "a.mts", "a.cts", "src/x/y.ts"]) expect(isSourcePath(p), p).toBe(true);
  for (const p of ["a.d.ts", "a.d.mts", "a.json", "a.css", "node_modules/x/a.js", "dist/a.js", "build/a.js", "coverage/a.js", ".next/a.js", "a.min.js", "web/dist/a.js"]) {
    expect(isSourcePath(p), p).toBe(false);
  }
});
