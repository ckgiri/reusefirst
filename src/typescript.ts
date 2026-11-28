import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import type * as TS from "typescript";
import { ReusefirstError } from "./types.js";

export type TypeScript = typeof TS;

let cached: TypeScript | undefined;

/**
 * Loads the `typescript` package (4.7 to 6.x, which have the compiler API), first next to
 * reusefirst, then from the project in `cwd`. TypeScript 7 (the native port) has no
 * JavaScript parser API, so it is skipped.
 */
export function loadTypeScript(cwd?: string): TypeScript {
  if (cached) return cached;
  const from = [import.meta.url, join(resolve(cwd ?? process.cwd()), "noop.js")];
  let unusable: string | undefined;
  for (const origin of from) {
    let ts: TypeScript | undefined;
    try {
      ts = createRequire(origin)("typescript") as TypeScript;
    } catch {
      continue; // try the next location
    }
    if (typeof ts?.createSourceFile === "function") return (cached = ts);
    unusable ??= typeof ts?.version === "string" ? ts.version : "unknown";
  }
  if (unusable) {
    throw new ReusefirstError(
      `reusefirst needs typescript 4.7 to 6.x for its parser API, but found typescript ${unusable}: npm i -D typescript@6`,
    );
  }
  throw new ReusefirstError("reusefirst needs the typescript package: npm i -D typescript");
}
